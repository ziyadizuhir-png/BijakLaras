package my.bijaklaras.lab

import androidx.media3.common.C
import androidx.media3.common.audio.AudioProcessor.AudioFormat
import androidx.media3.common.audio.AudioProcessor.UnhandledAudioFormatException
import androidx.media3.common.audio.BaseAudioProcessor
import androidx.media3.common.util.UnstableApi
import java.nio.ByteBuffer

@UnstableApi
class RustEq : BaseAudioProcessor() {
    init { System.loadLibrary("laras") }

    // Immutable gain snapshots cross from Compose to the playback thread.
    private class Snapshot(p: Profile, mode:Listen) {
        private val route=p.monitor(mode)
        val gains = route.first
        val trim = p.trim
        val bands = p.extra
        val data = ByteBuffer.allocateDirect(20*32).order(java.nio.ByteOrder.nativeOrder()).apply {
            route.second.forEach {
                putDouble(it.code.toDouble()).putDouble(it.hz).putDouble(it.q).putDouble(it.db)
            }
        }
    }
    @Volatile private var current = Snapshot(Profile("Lab",rigs.first()),Listen.TUNED)
    private var previous = current
    fun applyProfile(p:Profile,mode:Listen) { current = Snapshot(p,mode) }
    @Volatile var probe:Probe?=null
    private var synth=Synth()
    private val history = ByteBuffer.allocateDirect(216 * 8)

    private external fun render(
        pcm: ByteBuffer, bytes: Int, rate: Int, channels: Int, state: ByteBuffer,
        bass: Double, body: Double, vocal: Double, treble: Double, params:ByteBuffer, count:Int, trim:Double
    ): Boolean

    override fun onConfigure(input: AudioFormat): AudioFormat {
        if (input.encoding != C.ENCODING_PCM_16BIT || input.channelCount !in 1..2 ||
            input.sampleRate !in 12000..384000) throw UnhandledAudioFormatException(input)
        return input
    }

    override fun onFlush() {
        synth=Synth()
        for (i in 0 until 216) history.putDouble(i * 8, 0.0)
    }

    override fun queueInput(input: ByteBuffer) {
        val bytes = input.remaining()
        if (bytes == 0) return
        val output = replaceOutputBuffer(bytes)
        output.put(input)
        probe?.let {
            check(inputAudioFormat.channelCount==2)
            synth.fill(output,bytes,inputAudioFormat.sampleRate,it)
        }
        val snapshot = current
        if(previous.bands.size != snapshot.bands.size || snapshot.bands.indices.any { i ->
            val old=previous.bands[i]
            val next=snapshot.bands[i]
            old.hz!=next.hz || old.q!=next.q || old.kind!=next.kind
        }) {
            // A new Fc or Q must not inherit another filter's recursive state.
            for(i in 4 until 24) {
                history.putDouble(i*8,0.0)
                for(ch in 0..1) for(j in 0..3) history.putDouble((24+96*ch+4*i+j)*8,0.0)
            }
        }
        previous = snapshot
        val g = snapshot.gains
        check(render(output, bytes, inputAudioFormat.sampleRate, inputAudioFormat.channelCount,
            history, g[0].toDouble(), g[1].toDouble(), g[2].toDouble(), g[3].toDouble(),
            snapshot.data,snapshot.bands.size,snapshot.trim))
        output.flip()
    }
}
