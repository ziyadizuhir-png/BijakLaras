package my.bijaklaras.lab

import kotlin.math.*
import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale

val gridHz=List(480) { min(20000.0,20*2.0.pow(it/48.0)) }
fun curveSamples(c:Curve)=gridHz.map { f -> c.measured(f)?.minus(c.at(1000.0)) }
fun JSONObject.measurement(rig:String):List<Double?> {
    val raw=optJSONObject("rawFR") ?: return emptyList()
    require(raw.optString("rigType",rig)==rig)
    val x=raw.getJSONArray("freqs")
    val y=raw.getJSONArray("spl")
    require(x.length()==y.length() && x.length() in 20..50000)
    val c=Curve((0 until x.length()).joinToString("\n") { "${x.getDouble(it)} ${y.getDouble(it)}" })
    val lo=raw.optDouble("minMeasuredHz",20.0)
    val hi=raw.optDouble("maxMeasuredHz",20000.0)
    return curveSamples(c).mapIndexed { i,v -> v?.takeIf { gridHz[i] in lo..hi } }
}
fun JSONObject.samples():List<Double?> {
    val a=optJSONArray("measured") ?: return emptyList()
    require(a.length()==0 || a.length()==gridHz.size)
    return List(a.length()) { if(a.isNull(it)) null else a.getDouble(it).also { v -> require(v in -600.0..600.0) } }
}
fun delta(bands:List<Band>)=gridHz.map { f -> bands.sumOf { it.response(f) } }
fun anchor(values:List<Double>):List<Double> {
    val i=gridHz.indexOfFirst { it>=1000 }
    val ratio=ln(1000/gridHz[i-1])/ln(gridHz[i]/gridHz[i-1])
    val ref=values[i-1]+ratio*(values[i]-values[i-1])
    return values.map { it-ref }
}
fun smoothTarget(t:Tune):List<Double> {
    val raw=delta(t.bands())
    return anchor(gridHz.mapIndexed { i,f ->
        fun ramp(a:Double,b:Double)=(ln(f/a)/ln(b/a)).coerceIn(0.0,1.0)
        val sigma=((1+ramp(3500.0,4500.0)+ramp(7000.0,9000.0))/6+ramp(9000.0,12000.0)/2)/sqrt(8*ln(2.0))
        var sum=0.0
        var weight=0.0
        val radius=ceil(4*sigma*48).toInt()
        for(j in max(0,i-radius)..min(gridHz.lastIndex,i+radius)) {
            val d=log2(gridHz[j]/f)/sigma
            if(abs(d)>4) continue
            val w=exp(-0.5*d*d)
            sum+=raw[j]*w
            weight+=w
        }
        sum/weight
    })
}
fun targetText(values:List<Double>)=gridHz.indices.joinToString("\n") {
    String.format(Locale.ROOT,"%.5f\t%.4f",gridHz[it],values[it])
}

// Same two K-weight stages as src/dsp/grid.ts. Use attenuation only.
private fun weighting(f:Double):Double {
    val r=f/1681.974450955533
    val a=10.0.pow(3.999843853973347/20)
    val b=a.pow(0.4996667741545416)
    val q=0.7071752369554196
    val shelf=((1-a*r*r).pow(2)+(b*r/q).pow(2))/((1-r*r).pow(2)+(r/q).pow(2))
    val u=f/38.13547087602444
    return shelf*u.pow(4)/((1-u*u).pow(2)+(u/0.5003270373238773).pow(2))
}
fun matchGains(p:Profile,spectrum:List<Double>):List<Float> {
    val weighted=gridHz.mapIndexed { i,f -> weighting(f)*(spectrum.getOrNull(i) ?: 1.0) }
    val energy=listOf(Listen.ORIGINAL,Listen.BASE,Listen.TUNED).map { mode ->
        val curve=delta(p.audition(mode))
        curve.indices.sumOf { weighted[it]*10.0.pow(curve[it]/10) }.coerceAtLeast(1e-12)
    }
    return energy.map { sqrt(energy.minOrNull()!!/it).toFloat() }
}
