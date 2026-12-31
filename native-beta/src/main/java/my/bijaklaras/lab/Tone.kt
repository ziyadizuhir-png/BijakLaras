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
fun markedBand(left:Double,center:Double,right:Double,dip:Boolean):Band {
    require(left>=20 && left<center && center<right && right<=16000)
    val q=round(10*center/(right-left))/10
    return if(dip) Band(center,2.0,q.coerceIn(2.0,5.0)) else Band(center,-3.0,q.coerceIn(3.0,10.0))
}

// Called only on the Media3 audio thread. The transport supplies stereo silence.
// A persistent oscillator glides to UI changes without restarting the decoder.
class Synth {
    private var phase=0.0
    private var age=0L
    private var frequency=0.0
    private var gain=0.0
    private var seed=42
    private val delay=DoubleArray(4)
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
                // Two constant-peak bandpass sections, driven by bounded white noise.
                val w=step*frequency
                val alpha=sin(w)*sinh(ln(2.0)*w/(6*sin(w)))
                val a=alpha/(1+alpha)
                val b=2*cos(w)/(1+alpha)
                val c=(1-alpha)/(1+alpha)
                seed=1664525*seed+1013904223
                var x=seed/2147483648.0
                for(k in 0..2 step 2) {
                    val y=a*x+delay[k]
                    delay[k]=b*y+delay[k+1]
                    delay[k+1]= -a*x-c*y
                    x=y
                }
                (x*sqrt(3/a)).coerceIn(-3.0,3.0)
            } else {
                val fm=if(p.signal==Signal.WARBLE) 1+0.06*sin(12*PI*time) else 1.0
                phase=(phase+step*frequency*fm)%(2*PI)
                sqrt(2.0)*sin(phase)
            }
            gain=0.5-0.5*cos(PI*fade)
            val v=(amplitude*signal*gain).roundToInt().toShort()
            out.putShort(i*4,if(p.channel==2) 0.toShort() else v)
            out.putShort(i*4+2,if(p.channel==1) 0.toShort() else v)
        }
    }
}
