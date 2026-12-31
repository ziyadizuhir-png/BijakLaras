package my.bijaklaras.lab

import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.*
import android.app.Application
import android.content.Context
import android.net.Uri
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.AndroidViewModel
import androidx.activity.viewModels
import androidx.media3.common.AudioAttributes
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.audio.AudioSink
import androidx.media3.exoplayer.audio.DefaultAudioSink
import java.util.Locale
import kotlin.math.round

private val ice = Color(0xffa7ceff)
private val paper = Color(0xfff5f4ee)
private val night = Color(0xff10141c)
private val slate = Color(0xff1c2430)
private val muted = Color(0xffb2bdcc)

@UnstableApi
class LabModel(app: Application) : AndroidViewModel(app) {
    private val eq = RustEq()
    private val factory = object : DefaultRenderersFactory(app) {
        override fun buildAudioSink(context: Context, enableFloatOutput: Boolean,
            enableAudioTrackPlaybackParams: Boolean): AudioSink =
            DefaultAudioSink.Builder(context)
                .setEnableFloatOutput(false)
                .setAudioProcessors(arrayOf(eq)).build()
    }
    var failed by mutableStateOf(false)
    var playing by mutableStateOf(false)
    var title by mutableStateOf("")
    val player = ExoPlayer.Builder(app, factory).build().apply {
        setAudioAttributes(AudioAttributes.DEFAULT, true)
        setHandleAudioBecomingNoisy(true)
        repeatMode = Player.REPEAT_MODE_ONE
        addListener(object : Player.Listener {
            override fun onPlayWhenReadyChanged(value: Boolean, reason: Int) { playing = value }
            override fun onPlayerError(error: PlaybackException) {
                failed = true
                pause()
            }
        })
    }

    private val prefs=app.getSharedPreferences("studio",Context.MODE_PRIVATE)
    var profiles by mutableStateOf(prefs.getString("profiles",null)?.let { restore(it) }
        ?: listOf(Profile("Lab",rigs.first())))
    var index by mutableIntStateOf(prefs.getInt("active",0).coerceIn(profiles.indices))
    val profile get()=profiles[index]
    val gains get()=profile.draft.gains
    var enabled by mutableStateOf(true)
    var message by mutableStateOf("")
    var songs by mutableStateOf(listOf<Song>())
    var scanning by mutableStateOf(false)
    var song by mutableStateOf<Song?>(null)
    var axis by mutableIntStateOf(-1)
    var offset by mutableLongStateOf(0L)
    private var job:Job?=null
    private var saveJob:Job?=null
    var pending:Pair<String,String>?=null
    init { eq.applyProfile(profile,true) }

    fun save() {
        saveJob?.cancel()
        prefs.edit().putString("profiles",backup(profiles)).putInt("active",index).apply()
    }
    fun select(i:Int) {
        player.pause()
        index=i
        eq.applyProfile(profile,enabled)
        save()
    }
    fun edit(t:Tune) {
        profiles=profiles.toMutableList().apply { set(index,profile.copy(draft=t)) }
        eq.applyProfile(profile,enabled)
        saveJob?.cancel()
        saveJob=viewModelScope.launch { delay(400); save() }
    }
    fun update(newGains:List<Float> = gains,on:Boolean=enabled) {
        enabled=on
        edit(profile.draft.copy(gains=newGains))
    }
    fun confirm() {
        profiles=profiles.toMutableList().apply { set(index,profile.copy(saved=profile.draft)) }
        save()
        message="✓ "+profile.name
    }
    fun add(items:List<Profile>) {
        val incoming=items.distinctBy { it.name.trim().lowercase() to it.rig }.filter { p ->
            profiles.none { it.rig==p.rig && it.name.trim().equals(p.name.trim(),true) }
        }
        if(incoming.isEmpty() || incoming.size+profiles.size>100) { message="IEM · duplicate / limit"; return }
        val start=profiles.size
        profiles=profiles+incoming
        select(start)
        message="✓ +${incoming.size} / ${items.size} IEM"
    }
    fun read(uri:Uri,fr:Pair<String,String>?) {
        viewModelScope.launch {
            try {
                val items=withContext(Dispatchers.IO) {
                    val ctx=getApplication<Application>()
                    val text=ctx.contentResolver.openInputStream(uri)!!.bufferedReader().use { reader ->
                        val buffer=CharArray(8192)
                        buildString {
                            while(true) {
                                val n=reader.read(buffer)
                                if(n<0) break
                                require(length+n<=12_000_000)
                                append(buffer,0,n)
                            }
                        }
                    }
                    if(fr==null) restore(text) else {
                        val (name,rig)=fr
                        val file="ief-preference-2025-"+(if(rig==rigs.first()) "5128" else "711")+".txt"
                        val target=ctx.assets.open(file).bufferedReader().use { Curve(it.readText()) }
                        listOf(Profile(name,rig,fit(Curve(text),target)))
                    }
                }
                add(items)
            } catch(e:Exception) { message="Import ✕ · format / data" }
        }
    }
    fun write(uri:Uri?=null) {
        val (name,content)=pending ?: return
        pending=null
        viewModelScope.launch {
            message=try {
                withContext(Dispatchers.IO) { getApplication<Application>().export(name,content,uri) }
                "✓ "+(if(uri==null) "Downloads/BijakLaras/" else "")+name
            } catch(e:Exception) { "Export ✕" }
        }
    }
    fun load(uris:List<Uri>) {
        if(uris.size !in 1..3) { message="Max 3"; return }
        job?.cancel()
        songs=uris.distinct().map { Song(it,it.lastPathSegment?.substringAfterLast('/') ?: "Audio") }
        play(songs.first(),-1,resume=false)
        scanning=true
        job=viewModelScope.launch {
            val ctx=getApplication<Application>()
            try {
                for((i,track) in songs.withIndex()) {
                    val result=withContext(Dispatchers.IO) {
                        val named=track.copy(name=ctx.label(track.uri))
                        try { ctx.scan(named) } catch(e:Exception) { ensureActive(); named }
                    }
                    songs=songs.toMutableList().apply { set(i,result) }
                    if(song?.uri==track.uri) { song=result; title=result.name }
                }
            } finally { if(isActive) scanning=false }
        }
    }
    fun ranked(b:Int)=songs.filter { it.clips.isNotEmpty() }.sortedByDescending { it.clips[b].score }
    fun play(track:Song,b:Int,start:Long=if(b<0) 0L else track.clips[b].start,resume:Boolean=player.playWhenReady) {
        player.pause()
        failed=false
        title=track.name
        song=track
        axis=b
        offset=start.coerceIn(0L,maxOf(0L,track.length-12000))
        val item=MediaItem.Builder().setUri(track.uri)
        if(b>=0 && track.length>12000) item.setClippingConfiguration(MediaItem.ClippingConfiguration.Builder()
            .setStartPositionMs(offset).setEndPositionMs(offset+12000).build())
        player.setMediaItem(item.build())
        player.prepare()
        if(resume) player.play()
    }
    override fun onCleared() { player.release() }
}

@UnstableApi
class MainActivity : ComponentActivity() {
    private val model by viewModels<LabModel>()
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent {
            MaterialTheme(colorScheme = darkColorScheme(primary = ice, background = night,
                surface = slate, onSurface = paper, onPrimary = night)) { Lab(model) }
        }
    }
    override fun onStop() {
        if (!isChangingConfigurations) model.player.pause()
        model.save()
        super.onStop()
    }
}

@UnstableApi
@Composable
private fun Lab(model: LabModel) {
    var ms by remember { mutableStateOf(true) }
    val choose = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) {
        if (it.isNotEmpty()) model.load(it)
    }
    var tab by remember { mutableIntStateOf(0) }
    val player = model.player
    var position by remember { mutableLongStateOf(0L) }
    var duration by remember { mutableLongStateOf(0L) }
    var dragging by remember { mutableStateOf<Float?>(null) }
    LaunchedEffect(player) {
        while (true) {
            position = player.currentPosition
            duration = player.duration.coerceAtLeast(0L)
            kotlinx.coroutines.delay(300)
        }
    }
    Column(Modifier.fillMaxSize().background(night).safeDrawingPadding()
        .verticalScroll(rememberScrollState()).padding(20.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text("BIJAK LARAS   /   LAB  0.2", color = ice, fontSize = 12.sp, letterSpacing = 2.sp)
                Text(listOf(if (ms) "Laras" else "Tune","IEM","My Sound")[tab], color = paper, fontSize = 34.sp, fontWeight = FontWeight.Bold)
            }
            TextButton(onClick = { ms = !ms }) { Text(if (ms) "EN" else "BM") }
        }
        Row(Modifier.fillMaxWidth(),horizontalArrangement=Arrangement.SpaceBetween) {
            listOf(if(ms) "Laras" else "Tune","IEM","My Sound").forEachIndexed { i,label ->
                FilterChip(selected=tab==i,onClick={tab=i},label={Text(label)})
            }
        }
        Text(model.profile.name+"   /   "+model.profile.rig,color=ice)
        if(model.message.isNotEmpty()) TextButton(onClick={ model.message="" }) { Text(model.message+"   ×") }
        StudioPanel(model,tab,ms) { tab=0 }
        if(tab!=0) return@Column
        Surface(shape = MaterialTheme.shapes.extraLarge, color = paper, contentColor = night) {
            Column(Modifier.fillMaxWidth().padding(18.dp)) {
                Text("SMART LOOP    /    ${model.songs.size} · 3", fontSize = 11.sp, letterSpacing = 2.sp)
                Text(model.title.ifEmpty {
                    if (ms) "Pilih muzik sendiri" else "Choose your music"
                }, fontSize = 21.sp, fontWeight = FontWeight.Bold, maxLines = 2, overflow = TextOverflow.Ellipsis)
                if (duration > 0) {
                    Slider(value = dragging ?: (position.toFloat()/duration).coerceIn(0f,1f),
                        onValueChange = { dragging = it },
                        onValueChangeFinished = {
                            dragging?.let { player.seekTo((it * duration).toLong()) }
                            dragging = null
                        }, colors = SliderDefaults.colors(thumbColor = night, activeTrackColor = night))
                }
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    Button(onClick = { choose.launch(arrayOf("audio/*")) },
                        colors = ButtonDefaults.buttonColors(containerColor = night, contentColor = paper)) {
                        Text(if (ms) "Pilih lagu" else "Open file")
                    }
                    Button(onClick = { if (model.playing) player.pause() else player.play() },
                        enabled = model.title.isNotEmpty() && !model.failed) {
                        Text(if (model.playing) (if (ms) "Jeda" else "Pause") else (if (ms) "Main" else "Play"))
                    }
                }
                if (model.failed) Text(if (ms) "Gagal main. Cuba fail stereo lain." else "Playback failed. Try another stereo file.")
            }
        }
        Loops(model,ms)
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(if (ms) "Pelarasan EQ" else "Apply EQ", Modifier.weight(1f), color = paper, fontSize = 18.sp)
            TextButton(onClick = { model.update(flat) }) { Text("Reset") }
            Switch(checked = model.enabled, onCheckedChange = { model.update(on = it) })
        }
        Surface(shape = MaterialTheme.shapes.extraLarge) {
            Column(Modifier.padding(horizontal = 18.dp, vertical = 12.dp)) {
                listOf("Bass", "Body", if (ms) "Vokal" else "Vocal", "Treble").forEachIndexed { i, label ->
                    val value = model.gains[i]
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(label, fontWeight = FontWeight.SemiBold, fontSize = 18.sp)
                        Text(listOf("85 Hz","250 Hz · Beta","2 kHz","4.8 kHz")[i],
                            Modifier.weight(1f).padding(start = 10.dp), color = muted, fontSize = 12.sp)
                        Text(String.format(Locale.ROOT,"%+.2f dB",value), color = ice)
                    }
                    Slider(value = value, enabled = model.enabled, valueRange = ranges[i],
                        onValueChange = { v ->
                            model.update(model.gains.toMutableList().apply { this[i] = round(v*4)/4 })
                        })
                }
            }
        }
        Peaks(model,ms)
        Button(onClick={ model.confirm() },modifier=Modifier.fillMaxWidth()) { Text(if(ms) "Sahkan untuk My Sound" else "Confirm for My Sound") }
        Text("Preamp  −${16+model.profile.trim} dB  ·  EQ / Bypass",color=muted)
    }
}
