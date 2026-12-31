package my.bijaklaras.lab

import kotlin.math.*
import org.junit.Assert.*
import org.junit.Test

class LoopTest {
    @Test fun remembersOffsetsAndRanks() {
        val memory=LoopMemory<String>()
        val ranked=listOf("A","B","C")
        memory.remember(0,"B",4000)
        memory.remember(2,"C",8000)
        memory.remember(-1,"A",0)
        assertEquals("B",memory.choose(0,ranked))
        assertEquals("C",memory.choose(2,ranked))
        assertEquals(4000L,memory.start(0,"B",0))
        assertEquals(2000L,memory.start(2,"B",2000))
        assertEquals("A",memory.choose(0,listOf("A")))
        memory.clear()
        assertEquals("A",memory.choose(0,ranked))
        assertNull(memory.choose(2,emptyList()))
    }
    @Test fun focusGuard() {
        assertFalse(canResume(true,true,false))
        assertFalse(canResume(false,false,false))
        assertFalse(canResume(true,false,true))
        assertTrue(canResume(true,false,false))
    }
    @Test fun gatesQuietAndPenalizesStationaryTones() {
        fun score(level:Double,rich:Boolean):List<Clip> {
            val r=Rank(24000)
            repeat(48000) { i ->
                val t=i*2*PI/24000
                val x=if(rich) (sin(600*t)+sin(1000*t)+sin(1800*t)+sin(2500*t))*(if(i/12000%2==0) 0.5 else 1.0) else sin(1000*t)
                r.feed(x*level)
            }
            return r.clips()
        }
        assertTrue(score(0.001,false).isEmpty())
        assertTrue(score(0.2,true)[2].score>score(0.2,false)[2].score)
    }
}
