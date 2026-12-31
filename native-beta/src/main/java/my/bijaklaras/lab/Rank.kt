package my.bijaklaras.lab

import kotlin.math.*

data class Clip(val start:Long,val score:Double)

// One 2048-sample Hann spectrum per half second. Five scores and vocal RMS per frame, no retained PCM.
class Rank(private val rate:Int) {
    private val n=2048
    val total=DoubleArray(gridHz.size)
    private val bins=IntArray(n/2) { i -> (48*log2(max(1.0,i*rate.toDouble()/n/20))).roundToInt().coerceAtMost(total.lastIndex) }
    private val window=DoubleArray(n) { 0.5-0.5*cos(2*PI*it/n) }
    private val re=DoubleArray(n)
    private val im=DoubleArray(n)
    private var pos=0
    private val frames=mutableListOf<DoubleArray>()
    private var energy=0.0
    private val hop=(rate+1)/2
    private val binHz=rate.toDouble()/n
    private fun band(low:Int,high:Int)=max(1,floor(low/binHz).toInt())..min(n/2,ceil(high/binHz).toInt())
    private val whole=band(20,16000)
    private val bass=band(40,180)
    private val body=band(180,400)
    private val vocal=band(400,3500)
    private val treble=band(4500,14000)
    private val power=DoubleArray(n/2+1)
    fun feed(x:Double) {
        if(pos<n) energy+=x*x
        if(pos<n) re[pos]=x*window[pos]
        if(++pos==n) {
            val rms=sqrt(energy/n)
            frames.add(if(rms<0.005623413251903491) DoubleArray(6) else spectrum(rms))
            energy=0.0
        }
        if(pos==hop) pos=0
    }
    private fun spectrum(rms:Double):DoubleArray {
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
        for(i in 1..n/2) {
            power[i]=re[i]*re[i]+im[i]*im[i]
            if(i<n/2 && i*binHz in 20.0..20000.0) total[bins[i]]+=power[i]
        }
        val sum=whole.sumOf { power[it] }
        if(sum<=1e-24) return DoubleArray(6)
        val loud=0.3+0.7*((20*log10(rms)+45)/30).coerceIn(0.25,1.0)
        val v=vocal.sumOf { power[it] }
        val peak=vocal.maxByOrNull { power[it] }
        val spread=if(peak==null || v<=1e-24) 0.0 else {
            val local=(max(vocal.first,peak-1)..min(vocal.last,peak+1)).sumOf { power[it] }
            (1-(local/v-0.35)/0.45).coerceIn(0.08,1.0)
        }
        val b=bass.sumOf { power[it] }/sum*loud
        val voice=v/sum*loud*spread
        val high=treble.sumOf { power[it] }/sum*loud
        return doubleArrayOf(b,body.sumOf { power[it] }/sum*loud,voice,high,
            Math.cbrt(b*voice*high),sqrt(v))
    }
    private fun modulation(start:Int,end:Int):Double {
        var sum=0.0
        var count=0
        for(i in start until end) if(frames[i][5]>1e-12) { sum+=frames[i][5];count++ }
        if(count<2) return 0.25
        val mean=sum/count
        var diff=0.0
        var pairs=0
        for(i in start+1 until end) {
            val a=frames[i-1][5]
            val b=frames[i][5]
            if(min(a,b)>=mean*0.1) { diff+=abs(a-b);pairs++ }
        }
        return if(pairs==0) 0.25 else 0.25+0.75*(diff/pairs/mean/0.12).coerceIn(0.0,1.0)
    }
    fun clips():List<Clip> {
        val len=min(24,frames.size)
        if(len==0 || frames.none { it[0]+it[2]+it[3]>0 }) return emptyList()
        return List(5) { b ->
            var sum=0.0
            var best=Clip(0,-1.0)
            frames.forEachIndexed { i,v ->
                sum+=v[b]-(if(i>=len) frames[i-len][b] else 0.0)
                val start=i+1-len
                if(start>=0) {
                    val score=sum/len*(if(b==2) modulation(start,i+1) else 1.0)
                    if(score>best.score) best=Clip(start*hop*1000L/rate,score)
                }
            }
            best
        }
    }
}

// Keys live only for the loaded listening set. Whole-track mode never erases a loop.
internal class LoopMemory<T:Any> {
    private val choices=mutableMapOf<Int,T>()
    private val positions=mutableMapOf<Pair<Int,T>,Long>()
    fun remember(axis:Int,key:T,start:Long) {
        if(axis<0) return
        choices[axis]=key
        positions[axis to key]=start
    }
    fun choose(axis:Int,ranked:List<T>)=choices[axis]?.takeIf { it in ranked } ?: ranked.firstOrNull()
    fun start(axis:Int,key:T,default:Long)=positions[axis to key] ?: default
    fun clear() { choices.clear(); positions.clear() }
}

internal fun canResume(ready:Boolean,suppressed:Boolean,failed:Boolean)=ready && !suppressed && !failed
