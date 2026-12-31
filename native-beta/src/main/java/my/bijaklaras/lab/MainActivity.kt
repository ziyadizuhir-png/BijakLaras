package my.bijaklaras.lab

import androidx.lifecycle.viewModelScope
import androidx.activity.compose.BackHandler
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.Canvas
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.res.painterResource
import androidx.compose.foundation.Image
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
import kotlin.math.*

private val ice = Color(0xffa7ceff)
private val paper = Color(0xfff5f4ee)
private val night = Color(0xff0e0f12)
private val slate = Color(0xff17181d)
private val muted = Color(0xffb2bdcc)

@UnstableApi
class LabModel(app: Application) : AndroidViewModel(app) {
    private val eq = RustEq()
    private fun renderer(processor:RustEq,context:Context=getApplication<Application>()) = object : DefaultRenderersFactory(context) {
        override fun buildAudioSink(context: Context, enableFloatOutput: Boolean,
            enableAudioTrackPlaybackParams: Boolean): AudioSink =
            DefaultAudioSink.Builder(context)
                .setEnableFloatOutput(false)
                .setAudioProcessors(arrayOf(processor)).build()
    }
    var failed by mutableStateOf(false)
    var playing by mutableStateOf(false)
    var title by mutableStateOf("")
    val player = ExoPlayer.Builder(app, renderer(eq)).build().apply {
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

    private val toneEq=RustEq()
    var testing by mutableStateOf(false)
        private set
    private val tone=ExoPlayer.Builder(app,renderer(toneEq)).build().apply {
        setAudioAttributes(AudioAttributes.DEFAULT,true)
        setHandleAudioBecomingNoisy(true)
        addListener(object:Player.Listener {
            override fun onPlayerError(error:PlaybackException) { stopTone(); message="Sweep ✕" }
            override fun onEvents(player:Player,events:Player.Events) {
                if(testing && (!player.playWhenReady || player.playbackState==Player.STATE_ENDED ||
                    player.playbackSuppressionReason!=Player.PLAYBACK_SUPPRESSION_REASON_NONE)) stopTone()
            }
        })
    }
    fun startTone(probe:Probe) {
        player.pause()
        toneEq.probe=probe
        toneEq.applyProfile(profile,mode)
        tone.volume=player.volume
        tone.setMediaSource(androidx.media3.exoplayer.source.SilenceMediaSource.Factory().setDurationUs(100_000_000L).createMediaSource())
        tone.prepare()
        testing=true
        tone.play()
    }
    fun adjust(probe:Probe) { if(testing) toneEq.probe=probe }
    fun stopTone() {
        if(!testing) return
        testing=false
        tone.pause()
        tone.stop()
        toneEq.probe=null
    }
    private val targets=mutableMapOf<String,List<Double>>()
    fun reference(rig:String):List<Double> {
        if(rig=="OTHER") return emptyList()
        return targets.getOrPut(rig) {
            val suffix=if(rig==rigs.first()) "5128" else "711"
            val c=getApplication<Application>().assets.open("ief-preference-2025-$suffix.txt").bufferedReader().use { Curve(it.readText()) }
            gridHz.map { c.at(it)-c.at(1000.0) }
        }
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
    var ms by mutableStateOf(prefs.getBoolean("bm",true))
    var body by mutableStateOf(prefs.getBoolean("body",false))
    var mode by mutableStateOf(Listen.TUNED)
        private set
    fun audition(choice:Listen) {
        mode=choice
        eq.applyProfile(profile,choice)
        toneEq.applyProfile(profile,choice)
    }
    fun restoreAudio() = audition(if(enabled) Listen.TUNED else Listen.ORIGINAL)
    var pinkReady by mutableStateOf(false)
        private set
    init {
        restoreAudio()
        viewModelScope.launch {
            withContext(Dispatchers.Default) { Pink.sample(0) }
            pinkReady=true
        }
    }

    fun save() {
        saveJob?.cancel()
        prefs.edit().putBoolean("bm",ms).putBoolean("body",body).putString("profiles",backup(profiles)).putInt("active",index).apply()
    }
    fun select(i:Int) {
        player.pause()
        index=i
        restoreAudio()
        save()
    }
    fun edit(t:Tune) {
        profiles=profiles.toMutableList().apply { set(index,profile.copy(draft=t)) }
        eq.applyProfile(profile,mode)
        toneEq.applyProfile(profile,mode)
        saveJob?.cancel()
        saveJob=viewModelScope.launch { delay(400); save() }
    }
    fun update(newGains:List<Float> = gains,on:Boolean=enabled) {
        enabled=on
        mode=if(on) Listen.TUNED else Listen.ORIGINAL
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
                        val curve=Curve(text)
                        listOf(Profile(name,rig,fit(curve,target),measured=curveSamples(curve)))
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
    override fun onCleared() { testing=false; tone.release(); player.release() }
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
        model.stopTone()
        if (!isChangingConfigurations) model.player.pause()
        model.save()
        super.onStop()
    }
}

@UnstableApi
@Composable
private fun Lab(model: LabModel) {
    val ms=model.ms
    val choose = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) {
        if (it.isNotEmpty()) model.load(it)
    }
    var tab by rememberSaveable { mutableIntStateOf(0) }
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
    var sheet by remember { mutableStateOf("") }
    var volume by remember { mutableFloatStateOf(player.volume) }
    val tabs=listOf(if(ms) "Laras" else "Tune","IEM","My Sound")
    val profile=model.profile
    val body=model.body || model.gains[1]!=0f
    fun close() { model.stopTone(); model.restoreAudio(); sheet="" }
    BackHandler(enabled=sheet.isEmpty() && tab!=0) { tab=0 }
    DisposableEffect(model) { onDispose { model.stopTone(); model.restoreAudio() } }
    Column(Modifier.fillMaxSize().background(night).safeDrawingPadding()) {
        Row(Modifier.fillMaxWidth().padding(horizontal=16.dp,vertical=6.dp),verticalAlignment=Alignment.CenterVertically) {
            Row(Modifier.weight(1f).clickable { tab=1 }.heightIn(min=48.dp),verticalAlignment=Alignment.CenterVertically) {
                Image(painterResource(R.drawable.bijak_adaptive),null,Modifier.size(42.dp))
                Column(Modifier.padding(start=6.dp)) {
                    Text(profile.name,color=paper,fontWeight=FontWeight.Bold,maxLines=1,overflow=TextOverflow.Ellipsis)
                    Text((if(profile.base.isEmpty()) "EQ" else if(ms) "ASAS" else "BASE")+"  ·  "+profile.rig,color=ice,fontSize=11.sp)
                }
            }
            TextButton(onClick={model.ms=!ms;model.save()}) { Text(if(ms) "EN" else "BM") }
            IconButton(onClick={sheet="settings"},modifier=Modifier.semantics { contentDescription=if(ms) "Tetapan" else "Settings" }) { Text("⚙",fontSize=24.sp,color=paper) }
        }
        key(tab) {
        Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal=16.dp,vertical=6.dp),
            verticalArrangement=Arrangement.spacedBy(8.dp)) {
            if(model.message.isNotEmpty()) TextButton(onClick={model.message=""}) { Text(model.message+"  ×") }
            if(tab!=0) Text(tabs[tab],color=paper,fontSize=30.sp,fontWeight=FontWeight.Bold)
            StudioPanel(model,tab,ms) { tab=0 }
            if(tab==0) {
                Surface(shape=MaterialTheme.shapes.extraLarge,color=paper,contentColor=night) {
                    Column(Modifier.fillMaxWidth().padding(horizontal=16.dp,vertical=10.dp)) {
                        Row(verticalAlignment=Alignment.CenterVertically) {
                            Column(Modifier.weight(1f).clickable { choose.launch(arrayOf("audio/*")) }.heightIn(min=48.dp)) {
                                Text("SMART LOOP    ${model.songs.size} / 3   ＋",fontSize=11.sp,letterSpacing=1.sp)
                                Text(model.title.ifEmpty { if(ms) "Pilih lagu" else "Open music" },fontSize=19.sp,fontWeight=FontWeight.Bold,maxLines=1,overflow=TextOverflow.Ellipsis)
                            }
                            Button(onClick={if(model.title.isEmpty()) choose.launch(arrayOf("audio/*")) else if(model.playing) player.pause() else player.play()},
                                enabled=!model.failed,colors=ButtonDefaults.buttonColors(containerColor=night,contentColor=paper)) {
                                Text(if(model.title.isEmpty()) "+" else if(model.playing) (if(ms) "Jeda" else "Pause") else if(ms) "Main" else "Play")
                            }
                        }
                        if(model.failed) Text(if(ms) "Gagal main. Tekan tajuk untuk tukar lagu." else "Playback failed. Tap title to change track.")
                        if(duration>0) {
                            Row(verticalAlignment=Alignment.CenterVertically) {
                                Text(clock(position),fontSize=12.sp)
                                Box(Modifier.weight(1f).padding(horizontal=8.dp),contentAlignment=Alignment.Center) {
                                Canvas(Modifier.fillMaxWidth().height(42.dp)) {
                                    val progress=dragging ?: (position.toFloat()/duration).coerceIn(0f,1f)
                                    for(i in 0..53) {
                                        val h=(1.4+2.8*sin(i*0.27).pow(2)+1.5*abs(cos(i*0.63))).roundToInt()
                                        val head=(progress*53).roundToInt()
                                        for(j in -h..h) drawCircle(if(i==head) Color(0xff3374bd) else night.copy(alpha=if(i<head) 1f else 0.38f),
                                            size.width/170,Offset(size.width*(i+0.5f)/54,size.height/2+j*size.height/13))
                                    }
                                }
                                Slider(value=dragging ?: (position.toFloat()/duration).coerceIn(0f,1f),modifier=Modifier.fillMaxWidth(),
                                    onValueChange={ dragging=it },onValueChangeFinished={
                                        dragging?.let { player.seekTo((it*duration).toLong()) }; dragging=null
                                    },colors=SliderDefaults.colors(thumbColor=Color.Transparent,activeTrackColor=Color.Transparent,inactiveTrackColor=Color.Transparent))
                                }
                                Text(clock(duration),fontSize=12.sp)
                            }
                        }
                    }
                }
                if(model.song!=null) Row(verticalAlignment=Alignment.CenterVertically) {
                    Text("Vol",color=muted,fontSize=12.sp)
                    Slider(value=volume,onValueChange={volume=it; player.volume=it},modifier=Modifier.weight(1f).padding(horizontal=10.dp))
                    Text("${round(volume*100).toInt()}%",color=muted,fontSize=12.sp)
                }
                Loops(model,ms)
                Surface(shape=MaterialTheme.shapes.extraLarge) {
                    Column(Modifier.padding(horizontal=16.dp,vertical=8.dp)) {
                        val labels=listOf("Bass","Body",if(ms) "Vokal" else "Vocal","Treble")
                        val low=if(ms) listOf("Ringan","Nipis","Santai","Lembut") else listOf("Light","Thin","Relaxed","Smooth")
                        val high=if(ms) listOf("Padat","Tebal","Dekat","Cerah") else listOf("Punchy","Full","Forward","Bright")
                        labels.forEachIndexed { i,label ->
                            if(i!=1 || body) {
                                val value=model.gains[i]
                                Row(verticalAlignment=Alignment.CenterVertically,modifier=Modifier.heightIn(min=34.dp)) {
                                    Text(label,Modifier.weight(1f),fontWeight=FontWeight.SemiBold,fontSize=18.sp)
                                    Text(if(value==0f) "Neutral" else if(value<0) low[i] else high[i],color=if(value==0f) muted else ice,fontSize=13.sp)
                                }
                                val limit=if(value<0) -ranges[i].start else ranges[i].endInclusive
                                Slider(value=value/limit,enabled=model.enabled,valueRange=-1f..1f,
                                    modifier=Modifier.semantics { contentDescription=label },
                                    onValueChange={ v ->
                                        val gain=v*(if(v<0) -ranges[i].start else ranges[i].endInclusive)
                                        model.update(model.gains.toMutableList().apply { this[i]=round(gain*4)/4 })
                                    })
                                if(i!=3) HorizontalDivider(color=Color.White.copy(alpha=0.09f))
                            }
                        }
                    }
                }
                Row(verticalAlignment=Alignment.CenterVertically) {
                    Text("EQ",color=paper)
                    Switch(model.enabled,{model.update(on=it)},Modifier.padding(horizontal=8.dp))
                    Spacer(Modifier.weight(1f))
                    TextButton(onClick={model.update(flat)}) { Text("Reset") }
                }
            }
        }
        }
        if(tab==0) Row(Modifier.fillMaxWidth().padding(horizontal=14.dp,vertical=6.dp),horizontalArrangement=Arrangement.spacedBy(8.dp)) {
            OutlinedButton(onClick={model.audition(Listen.TUNED);sheet="peaks"},modifier=Modifier.weight(1f).heightIn(min=48.dp),contentPadding=PaddingValues(6.dp)) {
                Text("Peak & Dip"+if(profile.draft.peaks.isEmpty()) "" else " · ${profile.draft.peaks.size}")
            }
            Button(onClick={model.audition(Listen.TUNED);sheet="confirm"},modifier=Modifier.weight(1f).heightIn(min=48.dp),contentPadding=PaddingValues(6.dp),
                colors=ButtonDefaults.buttonColors(containerColor=paper,contentColor=night)) { Text(if(ms) "Sahkan Bunyi" else "Confirm Sound") }
        }
        HorizontalDivider(color=slate)
        Row(Modifier.fillMaxWidth()) {
            tabs.forEachIndexed { i,label ->
                val ink=if(i==tab) ice else muted
                Column(Modifier.weight(1f).clickable { tab=i }.padding(vertical=8.dp),horizontalAlignment=Alignment.CenterHorizontally) {
                    Canvas(Modifier.size(22.dp)) {
                        val w=size.width
                        for(j in 0..2) {
                            val y=w*(0.22f+j*0.28f)
                            if(i==0) {
                                drawLine(ink,Offset(0f,y),Offset(w,y),1.6.dp.toPx(),StrokeCap.Round)
                                drawCircle(ink,2.5.dp.toPx(),Offset(w*listOf(0.3f,0.7f,0.45f)[j],y))
                            } else if(i==2) for(k in 0..6) drawCircle(ink,1.1.dp.toPx(),Offset(k*w/6,y+0.10f*w*kotlin.math.sin(k.toFloat())))
                        }
                        if(i==1) {
                            drawArc(ink,180f,180f,false,style=androidx.compose.ui.graphics.drawscope.Stroke(2.dp.toPx()))
                            for(x in listOf(0.08f,0.92f)) drawLine(ink,Offset(x*w,w/2),Offset(x*w,w*0.83f),4.dp.toPx(),StrokeCap.Round)
                        }
                    }
                    Text(label,color=ink,fontSize=12.sp)
                }
            }
        }
    }
    if(sheet.isNotEmpty()) WorkflowSheet(model,ms,sheet,::close)
}

private fun clock(time:Long)=String.format(Locale.ROOT,"%d:%02d",time/60000,time/1000%60)
