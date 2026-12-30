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
    @Volatile var gains = listOf(0f, 0f, 0f, 0f)
    private val history = ByteBuffer.allocateDirect(36 * 8)

    private external fun render(
        pcm: ByteBuffer, bytes: Int, rate: Int, channels: Int, state: ByteBuffer,
        bass: Double, body: Double, vocal: Double, treble: Double
    ): Boolean

    override fun onConfigure(input: AudioFormat): AudioFormat {
        if (input.encoding != C.ENCODING_PCM_16BIT || input.channelCount !in 1..2 ||
            input.sampleRate !in 12000..384000) throw UnhandledAudioFormatException(input)
        return input
    }

    override fun onFlush() {
        for (i in 0 until 36) history.putDouble(i * 8, 0.0)
    }

    override fun queueInput(input: ByteBuffer) {
        val bytes = input.remaining()
        if (bytes == 0) return
        val output = replaceOutputBuffer(bytes)
        output.put(input)
        val g = gains
        check(render(output, bytes, inputAudioFormat.sampleRate, inputAudioFormat.channelCount,
            history, g[0].toDouble(), g[1].toDouble(), g[2].toDouble(), g[3].toDouble()))
        output.flip()
    }
}
