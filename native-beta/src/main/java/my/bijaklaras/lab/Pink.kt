package my.bijaklaras.lab

import kotlin.math.*

// Native port of v2.5 buildPeriodicThirdOctPinkWavetable. One immutable
// 1 MiB table for all frequencies, channels and ABC phases.
object Pink {
    private const val N=16384
    private const val STRIDE=16
    private const val MASK=N*STRIDE-1
    private val table=build()
    fun sample(index:Int)=table[index and MASK].toDouble()
    fun at(position:Double):Double {
        val i=position.toInt()
        val x=position-i
        return sample(i)*(1-x)+sample(i+1)*x
    }
    fun advance(position:Double,hz:Double,rate:Int):Double {
        val next=position+min(hz,rate*0.5/1.189207115002721)*STRIDE/rate
        return if(next>=table.size) next-table.size else next
    }
    private fun build():FloatArray {
        val re=DoubleArray(N)
        val im=DoubleArray(N)
        val limit=2.0.pow(0.25)
        var seed=0x37a36b19
        for(k in ceil(N/limit).toInt()..(N*limit).toInt()) {
            val d=abs(log2(k.toDouble()/N))*6
            val t=min(1.0,2*(1.5-d))
            val a=cos(PI*d/4)*t*t*(3-2*t)/sqrt(k.toDouble())
            seed=seed xor (seed shl 13)
            seed=seed xor (seed ushr 17)
            seed=seed xor (seed shl 5)
            val angle=seed*PI/2147483648.0
            val i=k and (N-1)
            re[i]=a*cos(angle)
            im[i]=a*sin(angle)
        }
        // Unscaled inverse FFT. Normalization follows carrier modulation.
        for(i in re.indices) {
            val j=Integer.reverse(i) ushr 18
            if(j>i) {
                val r=re[i]; re[i]=re[j]; re[j]=r
                val v=im[i]; im[i]=im[j]; im[j]=v
            }
        }
        var span=2
        while(span<=N) {
            for(k in 0 until span/2) {
                val c=cos(2*PI*k/span)
                val s=sin(2*PI*k/span)
                for(i in k until N step span) {
                    val j=i+span/2
                    val x=c*re[j]-s*im[j]
                    val y=c*im[j]+s*re[j]
                    re[j]=re[i]-x; im[j]=im[i]-y
                    re[i]+=x; im[i]+=y
                }
            }
            span*=2
        }
        val out=FloatArray(N*STRIDE)
        var sum=0.0
        for(j in 0 until STRIDE) {
            val t=j.toDouble()/STRIDE
            val u=1-t
            val s=t*u*0.5
            val c=cos(2*PI*j/STRIDE)
            val sn=sin(2*PI*j/STRIDE)
            fun interpolate(v:DoubleArray,i:Int)= -u*s*v[(i-1) and (N-1)]+
                (u+(2-3*t)*s)*v[i]+(t+(3*t-1)*s)*v[(i+1) and (N-1)]-t*s*v[(i+2) and (N-1)]
            for(i in re.indices) {
                val v=interpolate(re,i)*c-interpolate(im,i)*sn
                out[i*STRIDE+j]=v.toFloat()
                sum+=v
            }
        }
        val dc=sum/out.size
        for(i in out.indices) out[i]=(out[i]-dc).toFloat()
        val rms=sqrt(out.sumOf { it.toDouble()*it }/out.size)
        val gain=min(10.0.pow(-28.0/20)/rms,10.0.pow(-1.0/20)/out.maxOf { abs(it) })
        for(i in out.indices) out[i]=(out[i]*gain).toFloat()
        return out
    }
}
