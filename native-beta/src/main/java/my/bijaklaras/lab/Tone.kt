package my.bijaklaras.lab

import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.*

enum class Signal { SINE, WARBLE, NOISE }
data class Probe(val hz:Double,val signal:Signal,val channel:Int,val neighbors:List<Double>?=null) {
    init {
        require(hz in 20.0..16000.0 && channel in 0..2)
        require(neighbors==null || neighbors.size==3 && neighbors.all { it in 20.0..16000.0 })
    }
}
fun sweepHz(start:Double,seconds:Double,end:Double)=min(end,start*2.0.pow(seconds/10))
// Media3 SilenceMediaSource produces 44.1 kHz stereo before the output mixer.
const val PROBE_RATE=44100
fun validMarks(a:Double,b:Double,c:Double):Boolean {
    val lo=min(a,c)
    val hi=max(a,c)
    return lo>=20 && hi<=16000 && lo<b && b<hi && log2(hi/lo) in 0.03..2.0
}
fun markedBand(left:Double,center:Double,right:Double,dip:Boolean,rate:Int=PROBE_RATE):Band {
    require(validMarks(left,center,right) && rate>2*center)
    val w=2*PI*center/rate
    val width=abs(ln(right/left))
    val q=1/(2*sinh(width*w/(2*sin(w))))
    val bounded=if(dip) q.coerceIn(2.0,5.0) else q.coerceIn(3.0,10.0)
    return Band(center.roundToInt().toDouble(),if(dip) 2.0 else -3.0,(bounded*10).roundToInt()/10.0)
}
fun adjacent(f:Double,marks:List<Double>):List<Double> {
    val use=marks.size==3 && validMarks(marks[0],f,marks[2])
    val ratio=2.0.pow(1.0/6)
    val a=if(use) min(marks[0],marks[2])*0.95 else f/ratio
    val c=if(use) max(marks[0],marks[2])*1.05 else f*ratio
    return listOf(a,f,c).map { it.roundToInt().coerceIn(20,16000).toDouble() }
}
// Called only on the Media3 audio thread. The transport supplies stereo silence.
// A persistent oscillator glides to UI changes without restarting the decoder.
class Synth {
    private var phase=0.0
    private var age=0L
    private var frequency=0.0
    private var gain=0.0
    private var position=0.0
    fun fill(out:ByteBuffer,bytes:Int,rate:Int,p:Probe) {
        out.order(ByteOrder.nativeOrder())
        val glide=1-exp(-1.0/(0.008*rate))
        val amplitude=32767*10.0.pow(-28.0/20)
        val step=2*PI/rate
        repeat(bytes/4) { i ->
            val time=(age++).toDouble()/rate
            val slot=time%2.25
            val abc=p.neighbors
            val target=abc?.get((slot/0.75).toInt().coerceAtMost(2)) ?: p.hz
            if(frequency==0.0) frequency=target
            frequency+=(target-frequency)*glide
            val gate=if(abc==null) time else min(slot%0.75,0.7-slot%0.75)
            val fade=min(gate,100-time).coerceIn(0.0,0.025)/0.025
            val signal=if(p.signal==Signal.NOISE) {
                val sample=Pink.at(position)
                position=Pink.advance(position,frequency,rate)
                sample*32767
            } else {
                val fm=if(p.signal==Signal.WARBLE) 1+0.06*sin(12*PI*time) else 1.0
                phase=(phase+step*frequency*fm)%(2*PI)
                amplitude*sqrt(2.0)*sin(phase)
            }
            gain=0.5-0.5*cos(PI*fade)
            val v=(signal*gain).roundToInt().toShort()
            out.putShort(i*4,if(p.channel==2) 0.toShort() else v)
            out.putShort(i*4+2,if(p.channel==1) 0.toShort() else v)
        }
    }
}
