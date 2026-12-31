package my.bijaklaras.lab

import kotlin.math.*

class Curve(text:String) {
    private val points = text.lineSequence().mapNotNull { line ->
        val row = line.trim().split(Regex("[,;\\s]+"),limit=3)
        val hz = row.first().toDoubleOrNull() ?: return@mapNotNull null
        val db = row.getOrNull(1)?.toDoubleOrNull() ?: return@mapNotNull null
        require(db in -300.0..300.0 && hz.isFinite())
        if(hz<10 || hz>30000) null else hz to db
    }.toList()
    init {
        require(points.size>=20 && points.first().first<=40 && points.last().first>=8000)
        require(points.zipWithNext().all { (x,y) -> y.first>x.first && y.first/x.first<=1.6 })
    }
    val low get() = points.first().first
    val high get() = points.last().first
    fun measured(hz:Double)=if(hz in points.first().first..points.last().first) at(hz) else null
    fun at(hz:Double):Double {
        val i=points.binarySearchBy(hz) { it.first }
        if(i>=0) return points[i].second
        val (a,x)=points[-i-2]
        val (b,y)=points[-i-1]
        return x+(y-x)*ln(hz/a)/ln(b/a)
    }
}

// Layer 0 only. The manual controls and ear-guided cuts stay independent.
fun fit(measured:Curve,target:Curve):List<Band> = LayerZero(measured,target).solve()

private const val CAP = 2.5
private const val PRUNE = 0.15

private class LayerZero(measured:Curve,target:Curve) {
    private val low=maxOf(20.0,measured.low,target.low)
    private val high=minOf(10000.0,measured.high,target.high)
    private val n=gridHz.size
    private val first=gridHz.indexOfFirst { it>=low }
    private val last=gridHz.indexOfLast { it<=high && it<10000 }
    private val desired=DoubleArray(n)
    private val weights=DoubleArray(n)
    private val warped=DoubleArray(n) { tan(PI*gridHz[it]/48000) }
    private val bands=mutableListOf<Band>()
    private val trial=DoubleArray(n)

    init {
        val raw=DoubleArray(n)
        for(i in first..last) raw[i]=target.at(gridHz[i])-measured.at(gridHz[i])
        val mid=gridHz.indices.filter { gridHz[it] in 200.0..3000.0 }.map { raw[it] }.sorted()
        val offset=(mid[(mid.size-1)/2]+mid[mid.size/2])/2
        for(i in first..last) raw[i]-=offset

        // Extend only the measured endpoints into the Gaussian smoothing window.
        val sigma=0.85/sqrt(8*ln(2.0))
        for(i in first..last) {
            val f=gridHz[i]
            weights[i]=1.0
            desired[i]=raw[i]
            if(f<=5000) continue
            var sum=0.0
            var mass=0.0
            for(j in gridHz.indices) {
                val z=log2(gridHz[j]/f)/sigma
                if(abs(z)>4) continue
                val w=exp(-0.5*z*z)
                sum+=w*raw[j.coerceIn(first,last)]
                mass+=w
            }
            val blend=min(1.0,(f-5000)/500)
            desired[i]=(1-blend)*raw[i]+blend*(sum/mass).coerceIn(-CAP,CAP)
            weights[i]=when {
                f<5500 -> 1-0.7*blend
                f<=8000 -> 0.3-0.15*(f-5500)/2500
                else -> 0.15*(10000-f)/2000
            }
        }
    }

    private fun bounded(kind:String,hz:Double,db:Double,q:Double):Band {
        val fc=hz.coerceIn(if(kind=="HSC") 5500.0 else low,if(kind=="LSC") 500.0 else high)
        val t=((fc-5000)/500).coerceIn(0.0,1.0)
        return Band(fc,db.coerceIn(-10+7.5*t,6-3.5*t),q.coerceIn(0.5,4-2.8*t),kind)
    }

    private fun combine(base:DoubleArray,b:Band,out:DoubleArray) {
        val a=10.0.pow(b.db/40)
        val center=tan(PI*b.hz/48000)
        for(i in out.indices) out[i]=base[i]+b.responseAtRatio(warped[i]/center,a)
    }

    private fun total(skip:Int=-1):DoubleArray {
        val sum=DoubleArray(n)
        for(i in bands.indices) if(i!=skip) combine(sum,bands[i],sum)
        return sum
    }

    private fun error(y:DoubleArray):Double {
        var s=0.0
        for(i in first..last) {
            val d=desired[i]-y[i]
            s+=weights[i]*d*d
        }
        return s
    }

    private fun cost(base:DoubleArray,b:Band?=null):Double {
        if(b!=null) combine(base,b,trial)
        val y=if(b==null) base else trial
        var score=error(y)
        if(b?.kind=="PK" && b.db>0 && b.q>1.4) score+=35*b.db*(b.q-1.4).pow(2)
        for(i in y.indices) {
            if(gridHz[i]>5500 && abs(y[i])>CAP) score+=250*(abs(y[i])-CAP).pow(2)
            if(i>=12 && i<n-12 && y[i]>1) {
                val excess=y[i]-(y[i-12]+y[i+12])/2-1
                if(excess>0) score+=4*excess*excess
            }
        }
        return score
    }

    private fun seed(base:DoubleArray):Band? {
        val residual=DoubleArray(n) { desired[it]-base[it] }
        val used=BooleanArray(n)
        val options=mutableListOf<Band>()
        for(k in 0..3) {
            val i=(first..last).filterNot { used[it] }.maxByOrNull { weights[it]*abs(residual[it]) } ?: break
            val gain=residual[i]
            if(abs(gain)<PRUNE) break
            for(j in max(0,i-16)..min(n-1,i+16)) used[j]=true
            var l=i
            var r=i
            while(l>0 && residual[l-1]*sign(gain)>=abs(gain)/2) l--
            while(r<n-1 && residual[r+1]*sign(gain)>=abs(gain)/2) r++
            val q=(1.4/max(0.15,log2(gridHz[r]/gridHz[l]))).coerceIn(0.45,4.0)
            for(width in doubleArrayOf(q,q*0.55,q*1.65,0.707,1.5))
                options+=bounded("PK",gridHz[i],gain,width)
        }
        if(options.isEmpty()) return null
        fun shelves(kind:String,index:Int,vararg centers:Int) {
            if(abs(residual[index])<PRUNE) return
            for(fc in centers) if(fc<=gridHz[last]*1.05)
                for(q in doubleArrayOf(0.5,0.707,1.0)) options+=bounded(kind,fc.toDouble(),residual[index],q)
        }
        shelves("LSC",first,80,105,160,280,400)
        shelves("HSC",last,2500,4500,6500,8000,10000)
        val best=options.minBy { cost(base,it) }
        return best.takeIf { cost(base)-cost(base,it)>=0.001 }
    }

    private fun refine(start:Band,base:DoubleArray,scale:Double):Band {
        var best=start
        var score=cost(base,best)
        val gain=doubleArrayOf(1.5,0.55,0.18,0.06)
        val freq=doubleArrayOf(0.16,0.06,0.02,0.007)
        val width=doubleArrayOf(0.30,0.12,0.045,0.015)
        for(k in gain.indices) for(axis in 0..2) for(dir in intArrayOf(-1,1)) {
            val step=scale*dir
            for(move in 1..3) {
                val b=bounded(best.kind,
                    if(axis==1) best.hz*exp(step*freq[k]) else best.hz,
                    if(axis==0) best.db+step*gain[k] else best.db,
                    if(axis==2) best.q*exp(step*width[k]) else best.q)
                if(b==best) break
                val next=cost(base,b)
                if(next>=score-1e-9) break
                best=b
                score=next
            }
        }
        return best
    }

    private fun joint(passes:Int) {
        repeat(passes) { pass ->
            for(i in bands.indices) bands[i]=refine(bands[i],total(i),0.6.pow(pass))
        }
    }

    // Recheck the summed, rounded response, including tails beyond measured coverage.
    private fun enforceCap():List<Band> {
        repeat(121) {
            val y=total()
            val worst=gridHz.indices.filter { gridHz[it]>5500 }.maxBy { abs(y[it]) }
            if(abs(y[worst])<=CAP+0.0001)
                return if(error(y)<error(DoubleArray(n))) bands.toList() else emptyList()
            val same=bands.filter { it.response(gridHz[worst])*y[worst]>0 }
            val b=same.filter { it.hz>=5000 }.ifEmpty { same }
                .maxByOrNull { abs(it.response(gridHz[worst])) } ?: return emptyList()
            val db=round((b.db-sign(b.db)*0.1)*10)/10
            if(abs(db)<PRUNE) bands.remove(b) else bands[bands.indexOf(b)]=b.copy(db=db)
        }
        return emptyList()
    }

    fun solve():List<Band> {
        while(bands.size<8) {
            val base=total()
            val next=seed(base) ?: break
            bands+=refine(next,base,1.0)
            if(bands.size%2==0) joint(1)
        }
        joint(4)
        if(bands.removeAll { abs(it.db)<PRUNE }) joint(2)
        bands.sortBy { it.hz }
        for(i in bands.indices) {
            val b=bands[i]
            val fc=floor(b.hz+0.5).coerceIn(ceil(low),floor(high))
            val limited=bounded(b.kind,fc,b.db,b.q)
            bands[i]=limited.copy(db=floor(limited.db*10+0.5)/10,q=floor(limited.q*100+0.5)/100)
        }
        bands.removeAll { abs(it.db)<PRUNE }
        return enforceCap()
    }
}
