package my.bijaklaras.lab

import org.junit.Assert.*
import org.junit.Test

class ControlScaleTest {
    @Test fun fullTravelAndNeutral() {
        for(r in ranges) for(width in listOf(192f,288f,380f,744f)) {
            val s=ControlScale(r)
            assertEquals(r.start,s.fromTouch(-20f,width,16f))
            assertEquals(0f,s.fromTouch(width/2,width,16f))
            assertEquals(r.endInclusive,s.fromTouch(width+20,width,16f))
            for(n in (r.start*4).toInt()..(r.endInclusive*4).toInt()) {
                val gain=n/4f
                val x=16+s.position(gain)*(width-32)
                assertEquals(gain,s.fromTouch(x,width,16f))
            }
        }
    }
    @Test fun snapAndGuard() {
        val s=ControlScale(ranges.first())
        assertNull(s.fromTouch(10f,32f,16f))
        assertNull(s.fromTouch(Float.NaN,300f,16f))
        assertEquals(0f,s.snap(-0.14f),0f)
        assertEquals(0.25f,s.snap(0.16f),0f)
        assertEquals(-0.25f,s.snap(-0.16f),0f)
    }
    @Test fun resetPreservesOtherAxes() {
        val saved=listOf(-1f,1.25f,2.5f,-3f)
        assertEquals(listOf(-1f,1.25f,0f,-3f),resetAxis(saved,2))
        assertEquals(2.5f,saved[2],0f)
    }
}
