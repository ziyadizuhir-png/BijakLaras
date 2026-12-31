package my.bijaklaras.lab

import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts.*
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlin.math.*

@androidx.media3.common.util.UnstableApi
@Composable
fun Loops(m:LabModel,ms:Boolean) {
    val song=m.song ?: return
    if(m.scanning) LinearProgressIndicator(Modifier.fillMaxWidth())
    if(m.axis<0 || m.scanning) m.songs.forEachIndexed { i,s ->
        TextButton(onClick={ m.play(s,-1) },modifier=Modifier.fillMaxWidth()) {
            Text("0${i+1}    "+s.name,Modifier.weight(1f),maxLines=1,overflow=TextOverflow.Ellipsis,
                color=if(s.uri==song.uri) MaterialTheme.colorScheme.primary else Color.LightGray)
            Text(if(s.clips.isNotEmpty()) "✓" else if(m.scanning) "…" else if(ms) "Lagu penuh" else "Whole")
        }
    }
    if(m.scanning || m.songs.none { it.clips.isNotEmpty() }) return
    val names=listOf("Bass","Body",if(ms) "Vokal" else "Vocal","Treble","Full")
    Row(Modifier.horizontalScroll(rememberScrollState()),horizontalArrangement=Arrangement.spacedBy(6.dp)) {
        names.forEachIndexed { i,name ->
            if(i!=1 || m.body || m.gains[1]!=0f) FilterChip(selected=m.axis==i,onClick={m.play(m.ranked(i).first(),i)},label={ Text(name) })
        }
    }
    if(m.axis<0) return
    m.ranked(m.axis).forEachIndexed { i,s ->
        val t=s.clips[m.axis].start/1000
        TextButton(onClick={m.play(s,m.axis)},modifier=Modifier.fillMaxWidth()) {
            Text("#${i+1}    ${t/60}:${(t%60).toString().padStart(2,'0')}    "+s.name,
                color=if(song.uri==s.uri) MaterialTheme.colorScheme.primary else Color.LightGray,
                maxLines=1,overflow=TextOverflow.Ellipsis)
        }
    }
    Row(verticalAlignment=Alignment.CenterVertically) {
        TextButton(onClick={m.play(song,m.axis,m.offset-5000)}) { Text("−5 s") }
        Text("${m.offset/1000}s")
        TextButton(onClick={m.play(song,m.axis,m.offset+5000)}) { Text("+5 s") }
        TextButton(onClick={m.play(song,-1)}) { Text(if(ms) "Lagu penuh" else "Whole song") }
    }
}

@androidx.media3.common.util.UnstableApi
@Composable
private fun Graph(bands:List<Band>) {
    val points=remember(bands) { List(65) { i -> bands.sumOf { it.response(20*1000.0.pow(i/64.0)) } } }
    val span=maxOf(6.0,ceil(points.maxOf { abs(it) }))
    val ice=MaterialTheme.colorScheme.primary
    Surface(shape=MaterialTheme.shapes.extraLarge) {
        Column(Modifier.fillMaxWidth().padding(16.dp)) {
            Text("Δ EQ     /     ±${span.toInt()} dB     ·     48 kHz",color=ice)
            Canvas(Modifier.fillMaxWidth().height(106.dp)) {
                points.forEachIndexed { i,y ->
                    val x=size.width*i/64
                    for(j in -4..4) drawCircle(Color.White.copy(alpha=if(j==0) 0.26f else 0.08f),
                        1.dp.toPx(),Offset(x,size.height*(0.5f+j/10f)))
                    val cy=size.height*(0.5f-0.41f*(y/span).toFloat())
                    for(j in -2..2) drawCircle(ice.copy(alpha=1f-abs(j)*0.38f),1.6.dp.toPx(),Offset(x,cy+j*4.dp.toPx()))
                }
            }
            Row(Modifier.fillMaxWidth(),horizontalArrangement=Arrangement.SpaceBetween) {
                listOf("20","200","2k","20k Hz").forEach { Text(it,color=Color.LightGray) }
            }
        }
    }
}

@androidx.media3.common.util.UnstableApi
@Composable
fun StudioPanel(m:LabModel,tab:Int,ms:Boolean,back:()->Unit) {
    val p=m.profile
    var name by rememberSaveable { mutableStateOf("") }
    var rig by rememberSaveable { mutableStateOf(rigs.first()) }
    var importName by rememberSaveable { mutableStateOf("") }
    var importRig by rememberSaveable { mutableStateOf("") }
    val json=rememberLauncherForActivityResult(OpenDocument()) { it?.let { uri -> m.read(uri,null) } }
    val fr=rememberLauncherForActivityResult(OpenDocument()) { it?.let { uri -> m.read(uri,importName to importRig) } }
    val save=rememberLauncherForActivityResult(CreateDocument("application/octet-stream")) { if(it!=null) m.write(it) else m.pending=null }
    fun export(key:String,content:String,ext:String="txt") {
        val filename="BijakLaras-$key-${System.currentTimeMillis()}.$ext"
        m.pending=filename to content
        if(Build.VERSION.SDK_INT>=29) m.write() else save.launch(filename)
    }
    when(tab) {
        0 -> Unit
        1 -> {
            m.profiles.forEachIndexed { i,item ->
                FilterChip(selected=i==m.index,onClick={m.select(i);back()},label={
                    Text(item.name+"  ·  "+item.rig+"  ·  ${item.base.size} PEQ"+if(item.saved!=null) "  ✓" else "")
                })
            }
            p.base.forEach { Text("${it.kind}   ${it.hz.roundToInt()} Hz   ${it.db} dB   Q ${it.q}") }
            Button(onClick={export("PEQ",p.apo())}) { Text(if(ms) "Eksport PEQ · APO" else "Export PEQ · APO") }
            HorizontalDivider()
            OutlinedTextField(name,{name=it.take(80)},label={Text(if(ms) "Nama IEM baharu" else "New IEM name")},singleLine=true)
            Row(horizontalArrangement=Arrangement.spacedBy(8.dp)) {
                rigs.forEach { FilterChip(selected=rig==it,onClick={rig=it},label={Text(it)}) }
            }
            Row {
                Button(enabled=name.isNotBlank(),onClick={m.add(listOf(Profile(name.trim(),rig)))}) { Text("+ IEM") }
                TextButton(enabled=name.isNotBlank() && rig!="OTHER",onClick={
                    importName=name.trim(); importRig=rig; fr.launch(arrayOf("*/*"))
                }) { Text("FR → AutoEQ") }
            }
            Text(if(ms) "AutoEQ beta · FR dua lajur Hz dan dB, 40–8000 Hz. Sasaran IEF 2025 ikut rig."
                else "Beta fit · two columns Hz and dB, 40–8000 Hz. IEF 2025 by rig.")
            HorizontalDivider()
            Text(if(ms) "Import profil v2.5 / Lab. Nama sama dalam rig sama dilangkau." else "Import v2.5 / Lab profiles. Same name and rig skipped.")
            Row {
                TextButton(onClick={json.launch(arrayOf("*/*"))}) { Text("Import JSON") }
                TextButton(onClick={export("Lab",backup(m.profiles),"json")}) { Text(if(ms) "Eksport Lab" else "Export Lab") }
            }
        }
        else -> {
            var rigChoice by remember(p.rig) { mutableStateOf(p.rig) }
            Row(Modifier.horizontalScroll(rememberScrollState()),horizontalArrangement=Arrangement.spacedBy(6.dp)) {
                rigs.forEach { r -> FilterChip(selected=rigChoice==r,onClick={rigChoice=r},label={Text(r)}) }
            }
            val (count,t)=personal(m.profiles,rigChoice)
            Text("$count IEM    /    ${rigChoice}    ·    LAB")
            if(count==0) {
                Text(if(ms) "Sahkan tuning di Laras untuk mula." else "Confirm a tuning in Tune to begin.")
                return
            }
            Graph(t.bands())
            listOf("Bass","Body",if(ms) "Vokal" else "Vocal","Treble").forEachIndexed { i,label ->
                Text("%s     %+.2f dB".format(label,t.gains[i]))
            }
            Text(if(ms) "Purata profil disahkan. Peak bersama perlu 2 IEM dalam 1/6 oktaf dan semakan semula bagi ≥6 kHz."
                else "Confirmed profile average. Shared cuts need 2 IEMs within 1/6 octave and re-seat at ≥6 kHz.")
            t.peaks.forEach { Text("Peak   ${it.hz.roundToInt()} Hz   ${it.db} dB") }
            Button(enabled=rigChoice==p.rig,onClick={m.edit(p.draft.copy(gains=t.gains));back()}) {
                Text(if(ms) "Guna 4 slider pada draf" else "Apply four sliders to draft")
            }
            TextButton(onClick={export("MySound",Profile("My Sound",rigChoice,draft=t).apo())}) {
                Text(if(ms) "Eksport Δ My Sound · APO" else "Export My Sound delta · APO")
            }
        }
    }
}

@androidx.media3.common.util.UnstableApi
@Composable
fun Peaks(m:LabModel,ms:Boolean) {
    val t=m.profile.draft
    Text(if(ms) "Laras frekuensi, gain dan Q  ·  ${t.peaks.size}/10" else "Adjust frequency, gain and Q  ·  ${t.peaks.size}/10")
    t.peaks.forEachIndexed { i,b ->
        fun replace(next:Band) {
            m.edit(t.copy(peaks=t.peaks.toMutableList().apply { set(i,next) }))
        }
        Surface(shape=MaterialTheme.shapes.large) {
            Column(Modifier.padding(14.dp)) {
                Text("${b.hz.roundToInt()} Hz     ${b.db} dB     Q ${b.q}")
                Slider(value=log2(b.hz).toFloat(),valueRange=log2(20f)..log2(20000f),
                    onValueChange={replace(b.copy(hz=round(2.0.pow(it.toDouble())).coerceIn(20.0,20000.0),verified=false))})
                Slider(value=b.db.toFloat(),valueRange=minOf(-12f,b.db.toFloat())..maxOf(4f,b.db.toFloat()),
                    onValueChange={replace(b.copy(db=round(it*4.0)/4,verified=false))})
                Slider(value=b.q.toFloat(),valueRange=0.1f..maxOf(10f,b.q.toFloat()),
                    onValueChange={replace(b.copy(q=round(it*10.0)/10,verified=false))})
                Row(verticalAlignment=Alignment.CenterVertically) {
                    if(b.hz>=6000 && b.db<0) {
                        Checkbox(b.verified,{replace(b.copy(verified=it))})
                        Text("Re-seat ✓")
                    }
                    TextButton(onClick={m.edit(t.copy(peaks=t.peaks.filterIndexed { j,_ -> j!=i }))}) {
                        Text(if(ms) "Buang" else "Remove")
                    }
                }
            }
        }
    }
    TextButton(enabled=t.peaks.size<10,onClick={m.edit(t.copy(peaks=t.peaks+Band(6500.0,-2.0,4.0)))}) { Text("+ Peak / Dip") }
}

@OptIn(ExperimentalMaterial3Api::class)
@androidx.media3.common.util.UnstableApi
@Composable
fun WorkflowSheet(m:LabModel,ms:Boolean,sheet:String,close:()->Unit) {
    val p=m.profile
    val save=rememberLauncherForActivityResult(CreateDocument("application/octet-stream")) {
        if(it!=null) m.write(it) else m.pending=null
    }
    fun download(key:String,content:String) {
        val ext=if(key=="Lab") "json" else "txt"
        val name="BijakLaras-$key-${System.currentTimeMillis()}.$ext"
        m.pending=name to content
        if(Build.VERSION.SDK_INT>=29) m.write() else save.launch(name)
    }
    val json=rememberLauncherForActivityResult(OpenDocument()) { if(it!=null) { close();m.read(it,null) } }
    val title=when(sheet) {
        "settings" -> if(ms) "Tetapan" else "Settings"
        "peaks" -> "Peak & Dip"
        else -> if(ms) "Sahkan Bunyi" else "Confirm Sound"
    }
    ModalBottomSheet(onDismissRequest=close,sheetState=rememberModalBottomSheetState(skipPartiallyExpanded=true)) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal=20.dp,vertical=8.dp),
            verticalArrangement=Arrangement.spacedBy(10.dp)) {
            Row(verticalAlignment=Alignment.CenterVertically) {
                Text(title,Modifier.weight(1f),style=MaterialTheme.typography.headlineSmall)
                TextButton(onClick=close) { Text(if(ms) "Tutup" else "Close") }
            }
            if(sheet=="settings") {
                Row(verticalAlignment=Alignment.CenterVertically) {
                    Text(if(ms) "Papar slider Body" else "Show Body slider",Modifier.weight(1f))
                    Switch(m.body,{m.body=it;m.save()})
                }
                if(m.gains[1]!=0f && !m.body) Text(if(ms) "Body kekal kelihatan sehingga kembali ke 0 dB." else "Body remains visible until reset to 0 dB.")
                HorizontalDivider()
                Text(if(ms) "Sandaran profil" else "Profile backup")
                TextButton(onClick={json.launch(arrayOf("*/*"))}) { Text("Import JSON · v2.5 / Lab") }
                TextButton(onClick={download("Lab",backup(m.profiles));close()}) { Text(if(ms) "Eksport Lab" else "Export Lab") }
                Text("Bijak Laras Lab 0.2.1   ·   Kotlin + Rust")
            } else {
                Text(p.name+"   ·   "+p.rig)
                if(m.song!=null) Button(onClick={if(m.playing) m.player.pause() else m.player.play()},enabled=!m.failed) {
                    Text(if(m.playing) (if(ms) "Jeda" else "Pause") else if(ms) "Main" else "Play")
                }
                if(sheet=="peaks") {
                    Row(verticalAlignment=Alignment.CenterVertically) {
                        Text(if(ms) "Dengar dengan Peak & Dip" else "Listen with Peak & Dip",Modifier.weight(1f))
                        Switch(m.mode==Listen.TUNED,{m.audition(if(it) Listen.TUNED else Listen.NO_PEAKS)})
                    }
                    Peaks(m,ms)
                    Button(onClick=close,modifier=Modifier.fillMaxWidth()) { Text(if(ms) "Kembali ke Laras" else "Back to Tune") }
                } else {
                    val titles=if(ms) listOf("Asal","Asas","Talaan") else listOf("Original","Base","Tuned")
                    Row(Modifier.horizontalScroll(rememberScrollState()),horizontalArrangement=Arrangement.spacedBy(8.dp)) {
                        listOf(Listen.ORIGINAL,Listen.BASE,Listen.TUNED).forEachIndexed { i,mode ->
                            FilterChip(selected=m.mode==mode,enabled=mode!=Listen.BASE || p.base.isNotEmpty(),
                                onClick={m.audition(mode)},label={Text(titles[i])})
                        }
                    }
                    Text(if(ms) "Preamp sama. Kelantangan mungkin berbeza." else "Fixed preamp. Loudness may differ.")
                    Graph(p.audition(m.mode))
                    if(m.mode==Listen.TUNED) {
                        Text(if(ms) "Simpan talaan ini untuk My Sound" else "Save this tuning for My Sound")
                        if(p.saved!=null) Text(if(ms) "Menggantikan pengesahan terakhir untuk IEM ini." else "Replaces the last confirmation for this IEM.")
                        Button(onClick={m.confirm();close()},modifier=Modifier.fillMaxWidth()) { Text(if(ms) "Simpan sesi" else "Save session") }
                        TextButton(onClick={download("PEQ",p.apo());close()}) { Text(if(ms) "Eksport PEQ · APO" else "Export PEQ · APO") }
                    } else {
                        TextButton(onClick={m.audition(Listen.TUNED)}) { Text(if(ms) "Kembali ke Talaan untuk simpan" else "Return to Tuned to save") }
                    }
                }
            }
            Spacer(Modifier.height(16.dp))
        }
    }
}
