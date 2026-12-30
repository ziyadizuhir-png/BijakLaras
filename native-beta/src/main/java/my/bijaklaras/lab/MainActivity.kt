package my.bijaklaras.lab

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
private val flat = listOf(0f, 0f, 0f, 0f)
private val ranges = listOf(-6f..5f, -3f..3f, -3.5f..3.5f, -5f..6f)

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
    var gains by mutableStateOf(flat)
        private set
    var enabled by mutableStateOf(true)
        private set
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

    fun update(newGains: List<Float> = gains, on: Boolean = enabled) {
        gains = newGains
        enabled = on
        eq.gains = if (on) newGains else flat
    }

    fun load(uri: Uri) {
        player.pause()
        failed = false
        title = uri.lastPathSegment?.substringAfterLast('/') ?: "Audio"
        player.setMediaItem(MediaItem.fromUri(uri))
        player.prepare()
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
        super.onStop()
    }
}

@UnstableApi
@Composable
private fun Lab(model: LabModel) {
    var ms by remember { mutableStateOf(true) }
    val choose = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) {
        if (it != null) model.load(it)
    }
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
                Text("BIJAK LARAS   /   LAB", color = ice, fontSize = 12.sp, letterSpacing = 2.sp)
                Text(if (ms) "Laras" else "Tune", color = paper, fontSize = 34.sp, fontWeight = FontWeight.Bold)
            }
            TextButton(onClick = { ms = !ms }) { Text(if (ms) "EN" else "BM") }
        }
        Surface(shape = MaterialTheme.shapes.extraLarge, color = paper, contentColor = night) {
            Column(Modifier.fillMaxWidth().padding(18.dp)) {
                Text(if (ms) "ULANG LAGU" else "REPEAT TRACK", fontSize = 11.sp, letterSpacing = 2.sp)
                Text(player.mediaMetadata.title?.toString() ?: model.title.ifEmpty {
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
        Text(if (ms) "Gunakan butang volume telefon. Ruang kepala tetap 16 dB semasa EQ aktif dan tanpa EQ."
            else "Use phone volume keys. Fixed 16 dB headroom with EQ on or off.", color = muted, fontSize = 13.sp)
    }
}
