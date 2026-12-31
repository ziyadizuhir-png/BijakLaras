package my.bijaklaras.lab

import org.junit.Assert.*
import org.junit.Test

class StrengthTest {
    private val cut=Band(7100.0,-3.0,6.0,verified=true)
    private val off=Band(9000.0,3.0,4.0,enabled=false)
    private val t=Tune(peaks=listOf(cut,off),strength=50)
    private val p=Profile("A",rigs.first(),draft=t,saved=t)
    @Test fun oneResponse() {
        assertEquals(-1.5,p.extra.single().db,0.0)
        assertEquals(p.extra,p.monitor(Listen.TUNED).second)
        assertEquals(p.extra,p.audition(Listen.TUNED).drop(4))
        assertEquals(0.0,p.monitor(Listen.NO_PEAKS).second.single().db,0.0)
        assertTrue(p.apo().contains("Gain -1.500 dB"))
        assertFalse(p.apo().contains("9000.000"))
        assertEquals(0.0,p.trim,0.0)
    }
    @Test fun backupRestoresOriginalEdits() {
        val restored=restore(backup(listOf(p))).single()
        assertEquals(p,restored)
        assertEquals(listOf(cut),restored.draft.copy(strength=100).active)
        assertTrue(restored.draft.copy(strength=0).active.isEmpty())
    }
    @Test fun transferOnlyAudibleCuts() {
        val other=p.copy(name="B")
        assertEquals(-1.5,personal(listOf(p,other),p.rig).second.peaks.single().db,0.0)
        assertTrue(personal(listOf(p,other.copy(saved=t.copy(strength=0))),p.rig).second.peaks.isEmpty())
    }
    @Test fun oldBackupDefaults() {
        val legacy=backup(listOf(p)).replace("\"strength\":50,","").replace(",\"strength\":50","")
        assertEquals(100,restore(legacy).single().draft.strength)
    }
}
