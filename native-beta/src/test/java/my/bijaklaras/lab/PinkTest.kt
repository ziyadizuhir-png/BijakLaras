package my.bijaklaras.lab

import kotlin.math.*
import org.junit.Assert.*
import org.junit.Test

class PinkTest {
    @Test fun stableTable() {
        // Sampled from db955e9 src/audio/sweepMath.ts via Node 24.
        val indexes=listOf(0,1,124,2048,19998,154443,262143)
        val reference=listOf(-0.099669576,-0.105636902,-0.011578926,-0.015478199,-0.007285903,0.075294934,-0.077584296)
        indexes.forEachIndexed { i,n -> assertEquals(reference[i],Pink.sample(n),1e-6) }
        assertEquals(Pink.sample(0),Pink.sample(262144),0.0)
        assertEquals((Pink.sample(0)+Pink.sample(-1))/2,Pink.at(262143.5),1e-9)
        val energy=(0 until 262144).sumOf { Pink.sample(it).pow(2) }
        assertEquals(-28.0,10*log10(energy/262144),0.0001)
    }
}
