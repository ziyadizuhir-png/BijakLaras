package my.bijaklaras.lab

import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.*
import org.junit.Test
import org.junit.Assert.*

class ExperienceTest {
    @Test fun toneAndChannel() {
        val buf=ByteBuffer.allocate(48000*4).order(ByteOrder.nativeOrder())
        for(signal in Signal.entries) {
            Synth().fill(buf,buf.capacity(),48000,Probe(1000.0,signal,1))
            var energy=0.0
            for(i in 2400 until 48000) {
                assertEquals(0,buf.getShort(4*i+2).toInt())
                energy+=(buf.getShort(i*4)/32768.0).pow(2)
            }
            val db=10*log10(energy/45600)
            if(signal==Signal.NOISE) assertTrue(db in -45.0..-19.0)
            else assertEquals(-28.0,db,0.1)
            assertEquals(0,buf.getShort(0).toInt())
        }
    }
    @Test fun glideAndMarkers() {
        assertEquals(8000.0,sweepHz(4000.0,10.0,12000.0),0.01)
        assertEquals(12000.0,sweepHz(4000.0,30.0,12000.0),0.01)
        assertEquals(5.3,markedBand(5500.0,6000.0,6500.0,false).q,0.01)
        assertEquals(5.0,markedBand(5500.0,6000.0,6500.0,true).q,0.01)
        assertTrue(runCatching {markedBand(200.0,100.0,300.0,false)}.isFailure)
    }
    @Test fun stableMarkers() {
        // Reference evaluateStartTopEndMarkers at db955e9.
        assertEquals(5.4,markedBand(6500.0,6000.0,5500.0,false,48000).q,0.001)
        assertEquals(3.8,markedBand(9100.0,10000.0,10900.0,false).q,0.001)
        assertEquals(4.1,markedBand(9100.0,10000.0,10900.0,false,48000).q,0.001)
        assertEquals(6.3,markedBand(4300.0,4000.0,3700.0,false).q,0.001)
        assertFalse(validMarks(6000.0,6001.0,6002.0))
        assertFalse(validMarks(100.0,1000.0,6000.0))
        assertEquals(listOf(5225.0,6000.0,6825.0),adjacent(6000.0,listOf(6500.0,6000.0,5500.0)))
    }
    @Test fun referenceAndCoverage() {
        val c=Curve(java.io.File("../src/dsp/targets/ief-preference-2025-5128.txt").readText())
        assertEquals(480,gridHz.size)
        assertEquals(20000.0,gridHz.last(),0.0)
        val v=curveSamples(c).mapIndexed { i,value -> if(i<5) null else value }
        val p=Profile("FR",rigs.first(),measured=v)
        assertEquals(v,restore(backup(listOf(p))).single().measured)
        assertEquals(480,targetText(smoothTarget(Tune())).lines().size)
        assertTrue(fit(c,c).isEmpty())
    }
    @Test fun matchingOnlyAttenuates() {
        val p=Profile("A",rigs.first(),draft=Tune(listOf(5f,0f,0f,0f)))
        val levels=matchGains(p,emptyList())
        assertEquals(1f,levels.first(),0.0001f)
        assertTrue(levels.last()>0 && levels.last()<1)
        assertTrue(smoothTarget(Tune()).all { it==0.0 })
    }
}
