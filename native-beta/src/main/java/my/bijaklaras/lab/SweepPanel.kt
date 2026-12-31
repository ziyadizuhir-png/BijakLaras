package my.bijaklaras.lab

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.media3.common.util.UnstableApi
import kotlinx.coroutines.delay
import kotlin.math.*

@Composable
fun Choices(labels:List<String>,selected:Int,choose:(Int)->Unit) {
    Row(Modifier.horizontalScroll(rememberScrollState()),horizontalArrangement=Arrangement.spacedBy(6.dp)) {
        labels.forEachIndexed { i,text ->
            FilterChip(selected=i==selected,onClick={choose(i)},label={Text(text)})
        }
    }
}

@UnstableApi
@Composable
fun SweepPanel(m:LabModel,ms:Boolean) {
    val t=m.profile.draft
    var full by remember { mutableStateOf(false) }
    var hz by remember { mutableDoubleStateOf(6500.0) }
    var signal by remember { mutableIntStateOf(0) }
    var channel by remember { mutableIntStateOf(0) }
    var abc by remember { mutableStateOf(false) }
    var auto by remember { mutableStateOf(false) }
    var local by remember { mutableStateOf<Band?>(null) }
    var marks by remember { mutableStateOf(listOf<Double>()) }
    var pending by remember { mutableStateOf<Band?>(null) }
    val low=local?.let { max(20.0,it.hz/sqrt(2.0)) } ?: if(full) 20.0 else 4000.0
    val high=local?.let { min(16000.0,it.hz*sqrt(2.0)) } ?: if(full) 16000.0 else 12000.0
    val f=hz.coerceIn(low,high)
    val neighbors=if(abc) adjacent(f,marks) else null
    val valid=marks.size==3 && validMarks(marks[0],marks[1],marks[2])
    val probe=Probe(f,Signal.entries[signal],channel,neighbors)
    LaunchedEffect(probe) { m.adjust(probe) }
    LaunchedEffect(auto,m.testing,low,high) {
        if(!m.testing) { auto=false; return@LaunchedEffect }
        if(auto) {
            val start=f
            val epoch=android.os.SystemClock.elapsedRealtime()
            while(true) {
                delay(32)
                hz=sweepHz(start,(android.os.SystemClock.elapsedRealtime()-epoch)/1000.0,high)
                if(hz>=high) { auto=false; m.stopTone(); break }
            }
        }
    }
    fun stop() { auto=false; m.stopTone() }
    fun add(b:Band) {
        if(t.peaks.size<10) m.edit(t.copy(peaks=t.peaks+b))
        pending=null
        marks=emptyList()
    }
    Text(if(ms) "Mulakan pada volume rendah. Hentikan jika tidak selesa." else "Start at low volume. Stop if uncomfortable.")
    Choices(if(m.pinkReady) listOf("Sine","Warble","Pink ⅓ Oct") else listOf("Sine","Warble"),signal) { stop();signal=it }
    Choices(if(ms) listOf("Stereo","Kiri","Kanan") else listOf("Stereo","Left","Right"),channel) { stop();channel=it }
    Row(verticalAlignment=Alignment.CenterVertically) {
        Text("${f.roundToInt()} Hz",Modifier.weight(1f),style=MaterialTheme.typography.headlineMedium)
        TextButton(onClick={stop();local=null;full=!full;marks=emptyList();hz=f.coerceIn(if(full) 20.0 else 4000.0,if(full) 16000.0 else 12000.0)}) {
            Text(if(full) "4–12 kHz" else "20 Hz–16 kHz")
        }
    }
    Slider(log2(f).toFloat(),{auto=false;hz=round(2.0.pow(it.toDouble())).coerceIn(low,high)},valueRange=log2(low).toFloat()..log2(high).toFloat())
    Row(Modifier.fillMaxWidth(),horizontalArrangement=Arrangement.SpaceBetween) {
        Text("${low.roundToInt()} Hz")
        Text("${high.roundToInt()} Hz")
    }
    Row(Modifier.horizontalScroll(rememberScrollState()),horizontalArrangement=Arrangement.spacedBy(6.dp)) {
        Button(onClick={if(m.testing) stop() else m.startTone(probe)}) { Text(if(m.testing) (if(ms) "Henti" else "Stop") else "Tone") }
        FilterChip(selected=auto,onClick={
            if(auto) stop() else {
                abc=false;hz=low
                if(!m.testing) m.startTone(probe.copy(hz=low,neighbors=null))
                auto=true
            }
        },label={Text("Auto sweep")})
        FilterChip(selected=abc,onClick={stop();abc=!abc;hz=marks.getOrNull(1) ?: f},label={Text("A · B · C")})
    }
    val labels=if(ms) listOf("Mula","Puncak","Akhir") else listOf("Start","Top","End")
    Row(Modifier.fillMaxWidth(),horizontalArrangement=Arrangement.SpaceBetween) {
        labels.forEachIndexed { i,label ->
            OutlinedButton(enabled=i<=marks.size && (i==0 || round(f)!=marks[i-1]),onClick={
                marks=marks.take(i)+round(f)
            },contentPadding=PaddingValues(8.dp)) {
                Text(marks.getOrNull(i)?.let { "${it.toInt()} Hz" } ?: label)
            }
        }
        TextButton(onClick={marks=emptyList()}) { Text("Reset") }
    }
    if(marks.size==3) {
        if(valid) {
            val peak=markedBand(marks[0],marks[1],marks[2],false)
            val dip=markedBand(marks[0],marks[1],marks[2],true)
            Text("${peak.hz.toInt()} Hz    ·    Peak Q ${peak.q}    ·    Dip Q ${dip.q}")
        } else Text(if(ms) "Puncak perlu di tengah. Jarak mula–akhir mesti 0.03 hingga 2 oktaf."
            else "Bracket the centre with a span of 0.03 to 2 octaves.",color=MaterialTheme.colorScheme.error)
    }
    if(abc) Text(adjacent(f,marks).joinToString("   ·   ") { "${it.toInt()} Hz" })
    Row(horizontalArrangement=Arrangement.spacedBy(8.dp)) {
        listOf(false,true).forEach { dip ->
            Button(enabled=t.peaks.size<10 && (marks.isEmpty() || valid),onClick={
                stop()
                val b=if(marks.size==3) markedBand(marks[0],marks[1],marks[2],dip)
                    else if(dip) Band(round(f),2.0,3.0) else Band(round(f),-3.0,6.0)
                if(t.active.any { abs(it.response(b.hz))>=1.5 || abs(b.response(it.hz))>=1.5 }) pending=b else add(b)
            }) { Text(if(dip) "+ Dip" else "+ Peak") }
        }
    }
    pending?.let { b ->
        AlertDialog(onDismissRequest={pending=null},title={Text(if(ms) "Penapis bertindih" else "Overlapping filters")},
            text={Text("${b.hz.toInt()} Hz · ${b.db} dB")},
            confirmButton={TextButton(onClick={add(b)}) { Text(if(ms) "Tambah juga" else "Add anyway") }},
            dismissButton={TextButton(onClick={pending=null}) { Text(if(ms) "Batal" else "Cancel") }})
    }
    Peaks(m,ms) { b ->
        stop();local=b;marks=emptyList();abc=false
        hz=max(20.0,b.hz/sqrt(2.0))
        m.startTone(probe.copy(hz=hz,neighbors=null));auto=true
    }
}
