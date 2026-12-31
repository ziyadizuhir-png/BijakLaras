package my.bijaklaras.lab

import kotlin.math.*
import org.junit.Assert.*
import org.junit.Test

class LayerZeroTest {
    private fun curve(points:List<Double> = gridHz,db:(Double)->Double) =
        Curve(points.joinToString("\n") { "$it ${db(it)}" })
    private val reference=curve { 0.0 }

    @Test fun ignoresLevelAndUpperAir() {
        assertTrue(fit(reference,reference).isEmpty())
        assertTrue(fit(curve { if(it>10000) -50.0 else 87.0 },reference).isEmpty())
    }

    @Test fun respectsCoverageAndCombinedTrebleLimit() {
        val partial=gridHz.filter { it in 40.0..8000.0 }+8000.0
        val result=fit(curve(partial) { if(it<150) 5.0 else if(it>5000) -15.0 else 0.0 },reference)
        assertTrue(result.size in 1..8)
        assertTrue(result.all { it.hz in 40.0..8000.0 })
        for(f in gridHz.filter { it>5500 }) assertTrue(abs(result.sumOf { it.response(f) })<=2.5001)
    }

    @Test fun matchesStableResponseAt48k() {
        // v2.5 src/dsp/autoeq.ts fitAutoEQ, 48 points/octave and 48 kHz
        val expected=listOf(Band(116.0,-3.4,0.55,"LSC"),Band(733.0,0.6,0.59),
            Band(1656.0,-0.7,3.26),Band(2142.0,-2.5,2.17),Band(2819.0,-1.2,2.52),Band(6566.0,2.5,0.81))
        val actual=fit(curve { f ->
            4/(1+(f/130).pow(2))+3*exp(-(log2(f/2200)/0.45).pow(2)/2)-2*exp(-(log2(f/7000)/0.6).pow(2)/2)
        },reference)
        val deviation=gridHz.maxOf { f -> abs(expected.sumOf { it.response(f) }-actual.sumOf { it.response(f) }) }
        assertTrue("max delta $deviation dB, bands $actual",deviation<0.1)
    }
}
