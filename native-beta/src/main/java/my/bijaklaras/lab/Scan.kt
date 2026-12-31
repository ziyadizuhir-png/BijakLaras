package my.bijaklaras.lab

import android.content.Context
import android.media.*
import android.net.Uri
import android.provider.OpenableColumns
import java.nio.ByteOrder
import kotlinx.coroutines.*

data class Song(val uri:Uri,val name:String,val clips:List<Clip> = emptyList(),val length:Long=0,val spectrum:List<Double> = emptyList())
fun Context.label(uri:Uri) = runCatching {
    contentResolver.query(uri,arrayOf(OpenableColumns.DISPLAY_NAME),null,null,null)?.use {
        if(it.moveToFirst()) it.getString(0) else null
    }
}.getOrNull() ?: uri.lastPathSegment?.substringAfterLast('/') ?: "Audio"

suspend fun Context.scan(song:Song):Song {
    val source=MediaExtractor()
    try {
        source.setDataSource(this,song.uri,null)
        val index=(0 until source.trackCount).first {
            source.getTrackFormat(it).getString(MediaFormat.KEY_MIME)?.startsWith("audio/")==true
        }
        source.selectTrack(index)
        val f=source.getTrackFormat(index)
        val decoder=MediaCodec.createDecoderByType(f.getString(MediaFormat.KEY_MIME)!!)
        try {
            decoder.configure(f,null,null,0)
            decoder.start()
            val info=MediaCodec.BufferInfo()
            var inputDone=false
            var rank:Rank?=null
            var samples=0L
            var rate=0
            var idle=0
            while(true) {
                currentCoroutineContext().ensureActive()
                if(!inputDone) {
                    val i=decoder.dequeueInputBuffer(2000)
                    if(i>=0) {
                        val size=source.readSampleData(decoder.getInputBuffer(i)!!,0)
                        inputDone=size<0
                        if(inputDone) decoder.queueInputBuffer(i,0,0,0,MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                        else {
                            decoder.queueInputBuffer(i,0,size,source.sampleTime,0)
                            source.advance()
                        }
                    }
                }
                val i=decoder.dequeueOutputBuffer(info,3000)
                if(i<0) { check(++idle<1500); continue }
                idle=0
                try {
                    if(info.size>0) {
                        val fmt=decoder.getOutputFormat(i)
                        val ch=fmt.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
                        val sr=fmt.getInteger(MediaFormat.KEY_SAMPLE_RATE)
                        require(ch in 1..2 && sr in 12000..384000 && (rate==0 || rate==sr))
                        require(!fmt.containsKey(MediaFormat.KEY_PCM_ENCODING) ||
                            fmt.getInteger(MediaFormat.KEY_PCM_ENCODING)==AudioFormat.ENCODING_PCM_16BIT)
                        rate=sr
                        val analyzer=rank ?: Rank(rate).also { rank=it }
                        val buf=decoder.getOutputBuffer(i)!!.order(ByteOrder.nativeOrder())
                        while(buf.remaining()>=2*ch) {
                            val left=buf.short.toInt()
                            analyzer.feed(if(ch==2) (left+buf.short)/65536.0 else left/32768.0)
                            samples++
                        }
                    }
                } finally { decoder.releaseOutputBuffer(i,false) }
                if(info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) break
                require(samples<=rate*3600L)
            }
            return song.copy(clips=rank!!.clips(),length=samples*1000/rate,spectrum=rank!!.total.toList())
        } finally { decoder.release() }
    } finally { source.release() }
}
