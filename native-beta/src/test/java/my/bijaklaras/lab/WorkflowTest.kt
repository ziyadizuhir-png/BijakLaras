package my.bijaklaras.lab

import org.junit.Test
import org.junit.Assert.*
import kotlin.math.*

class WorkflowTest {
    private val base=Band(350.0,2.0,1.2)
    private val cut=Band(6700.0,-3.0,4.0,verified=true)
    private val tune=Tune(listOf(1f,-1f,2f,-2f),listOf(cut))
    private val p=Profile("A",rigs.first(),listOf(base),tune,tune)

    @Test fun routesMatchGraphs() {
        for(mode in Listen.entries) {
            val (g,b)=p.monitor(mode)
            val audible=(Tune(g).bands()+b).filter { it.db!=0.0 }
            assertEquals(p.audition(mode).toSet(),audible.toSet())
        }
        assertEquals(listOf(base),p.audition(Listen.BASE))
        assertFalse(cut in p.audition(Listen.NO_PEAKS))
        assertTrue(p.audition(Listen.ORIGINAL).isEmpty())
    }
    @Test fun backupRoundTrip() { assertEquals(listOf(p),restore(backup(listOf(p)))) }
    @Test fun rigAndReseat() {
        val second=p.copy(name="B")
        assertEquals(1,personal(listOf(p,second),p.rig).second.peaks.size)
        assertTrue(personal(listOf(p,second.copy(rig=rigs[1])),p.rig).second.peaks.isEmpty())
        assertTrue(personal(listOf(p,second.copy(saved=Tune(peaks=listOf(cut.copy(verified=false))))),p.rig).second.peaks.isEmpty())
    }
    @Test fun stableBackup() {
        val data="""{"app":"bijak-laras","schemaVersion":1,"data":{"iems":[{"id":"a","name":"One","rigType":"IEC-711","layer0Filters":[],"draftLayerA":{"bass":1,"vocal":2,"treble":3},"draftLayerB":[]}],"sessions":[]}}"""
        assertEquals(listOf(1f,0f,2f,3f),restore(data).single().draft.gains)
    }
    @Test fun windows() {
        val rank=Rank(24000)
        repeat(24*24000) { rank.feed(sin(2*PI*it*(if(it<12*24000) 100 else 7000)/24000)) }
        val clips=rank.clips()
        assertEquals(0L,clips[0].start)
        assertEquals(12000L,clips[3].start)
    }
}
