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
    fun measured(hz:Double)=if(hz in points.first().first..points.last().first) at(hz) else null
    fun at(hz:Double):Double {
        val i=points.binarySearchBy(hz) { it.first }
        if(i>=0) return points[i].second
        val (a,x)=points[-i-2]
        val (b,y)=points[-i-1]
        return x+(y-x)*ln(hz/a)/ln(b/a)
    }
}

// Greedy broad peaks on the shared measured range. Stop on diminishing returns.
fun fit(measured:Curve,target:Curve):List<Band> {
    val grid = List(92) { 40.0*2.0.pow(it/12.0) }
    val diff = grid.map { target.at(it)-measured.at(it) }
    val align = diff.filterIndexed { i,_ -> grid[i] in 200.0..2000.0 }.average()
    val residual = DoubleArray(grid.size) { (diff[it]-align).coerceIn(-9.0,4.0) }
    val out = mutableListOf<Band>()
    val candidates = (0..84 step 3).flatMap { i ->
        listOf(0.75,1.5,2.5).map { q ->
            val b=Band(grid[i],1.0,q)
            b to grid.map { b.response(it) }
        }
    }
    for (pass in 1..8) {
        var best:Band?=null
        var improvement=1.0
        for((b,shape) in candidates) {
            if(out.any { abs(log2(it.hz/b.hz))<0.24 }) continue
            val dot=shape.indices.sumOf { shape[it]*residual[it] }
            val norm=shape.sumOf { it*it }
            val g=(round(dot/(norm+0.25)*4)/4).coerceIn(-6.0,if(b.hz>=4000) 0.0 else 3.0)
            val score=2*g*dot-g*g*norm
            if(score>improvement) { best=b.copy(db=g); improvement=score }
        }
        val pick=best ?: break
        out.add(pick)
        grid.indices.forEach { residual[it]-=pick.response(grid[it]) }
    }
    return out.sortedBy { it.hz }
}
