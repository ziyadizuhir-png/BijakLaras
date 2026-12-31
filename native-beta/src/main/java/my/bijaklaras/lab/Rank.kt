package my.bijaklaras.lab

import kotlin.math.*

data class Clip(val start:Long,val score:Double)

// One 2048-sample Hann spectrum per half second. Retain only five scores per frame.
class Rank(private val rate:Int) {
    private val n=2048
    val total=DoubleArray(gridHz.size)
    private val bins=IntArray(n/2) { i -> (48*log2(max(1.0,i*rate.toDouble()/n/20))).roundToInt().coerceAtMost(total.lastIndex) }
    private val window=DoubleArray(n) { 0.5-0.5*cos(2*PI*it/n) }
    private val re=DoubleArray(n)
    private val im=DoubleArray(n)
    private var pos=0
    private val frames=mutableListOf<DoubleArray>()
    fun feed(x:Double) {
        if(pos<n) re[pos]=x*window[pos]
        if(++pos==n) frames.add(spectrum())
        if(pos==rate/2) pos=0
    }
    private fun spectrum():DoubleArray {
        im.fill(0.0)
        for(i in 0 until n) {
            val j=Integer.reverse(i) ushr 21
            if(j>i) { val t=re[i]; re[i]=re[j]; re[j]=t }
        }
        var span=2
        while(span<=n) {
            for(k in 0 until span/2) {
                val c=cos(2*PI*k/span)
                val s=-sin(2*PI*k/span)
                for(i in k until n step span) {
                    val j=i+span/2
                    val x=c*re[j]-s*im[j]
                    val y=c*im[j]+s*re[j]
                    re[j]=re[i]-x; im[j]=im[i]-y
                    re[i]+=x; im[i]+=y
                }
            }
            span*=2
        }
        val power=DoubleArray(4)
        for(i in 1 until n/2) {
            val hz=i*rate/n
            if(hz in 20..20000) total[bins[i]]+=re[i]*re[i]+im[i]*im[i]
            if(hz !in 25..14000) continue
            val b=when { hz<150 -> 0; hz<500 -> 1; hz<4000 -> 2; else -> 3 }
            power[b]+=re[i]*re[i]+im[i]*im[i]
        }
        val sum=power.sum()
        val energy=ln(1+sum)
        return DoubleArray(5) { b ->
            if(b==4) energy*power.sumOf { sqrt(it/(sum+1e-10)) }/2
            else energy*sqrt(power[b]/(sum+1e-10))
        }
    }
    fun clips():List<Clip> {
        val len=min(24,frames.size)
        require(len>0)
        return List(5) { b ->
            var sum=0.0
            var best=Clip(0,-1.0)
            frames.forEachIndexed { i,v ->
                sum+=v[b]
                if(i>=len) sum-=frames[i-len][b]
                if(i>=len-1 && sum/len>best.score) best=Clip((i+1-len)*500L,sum/len)
            }
            best
        }
    }
}
