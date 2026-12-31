package my.bijaklaras.lab

import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts.*
import androidx.compose.foundation.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp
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
    if(m.scanning) {
        Text((if(ms) "Menganalisis lagu" else "Analyzing music")+"  ·  ${m.songs.size}",style=MaterialTheme.typography.labelMedium)
        LinearProgressIndicator(Modifier.fillMaxWidth())
    }
    if(m.axis<0 || m.scanning) {
        SongStrip(m.songs,song,-1,ms) { m.play(it,-1) }
    }
    if(m.scanning || m.songs.none { it.clips.isNotEmpty() }) return
    val names=listOf("Bass","Body",if(ms) "Vokal" else "Vocal","Treble","Full")
    Row(Modifier.horizontalScroll(rememberScrollState()),horizontalArrangement=Arrangement.spacedBy(6.dp)) {
        listOf(4,0,1,2,3).forEach { i ->
            val name=names[i]
            if(i!=1 || m.body || m.gains[1]!=0f) FilterChip(selected=m.axis==i,onClick={m.category(i)},label={ Text(name) })
        }
    }
    if(m.axis<0) return
    val axis=m.axis
    SongStrip(m.ranked(axis),song,axis,ms) { m.play(it,axis) }
    Row(Modifier.horizontalScroll(rememberScrollState()),verticalAlignment=Alignment.CenterVertically) {
        TextButton(onClick={m.play(song,axis,m.offset-4000)}) { Text("−4 s") }
        Text("${m.offset/1000}s")
        TextButton(onClick={m.play(song,axis,m.offset+4000)}) { Text("+4 s") }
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
            ProfileChart(p,Listen.TUNED,ms)
            p.base.forEach { Text("${it.kind}   ${it.hz.roundToInt()} Hz   ${it.db} dB   Q ${it.q}") }
            Button(onClick={export("PEQ",p.apo())}) { Text(if(ms) "Eksport PEQ · APO" else "Export PEQ · APO") }
            HorizontalDivider()
            OutlinedTextField(name,{name=it.take(80)},label={Text(if(ms) "Nama IEM baharu" else "New IEM name")},singleLine=true)
            Row(Modifier.horizontalScroll(rememberScrollState()),horizontalArrangement=Arrangement.spacedBy(8.dp)) {
                rigs.forEach { FilterChip(selected=rig==it,onClick={rig=it},label={Text(it)}) }
            }
            Row(Modifier.horizontalScroll(rememberScrollState())) {
                Button(enabled=name.isNotBlank(),onClick={m.add(listOf(Profile(name.trim(),rig)))}) { Text("+ IEM") }
                TextButton(enabled=name.isNotBlank() && rig!="OTHER",onClick={
                    importName=name.trim(); importRig=rig; fr.launch(arrayOf("*/*"))
                }) { Text("FR → AutoEQ") }
            }
            Text(if(ms) "AutoEQ beta · FR dua lajur Hz dan dB, sekurang-kurangnya 40–8000 Hz. Sasaran IEF 2025 ikut rig."
                else "Beta fit · two columns Hz and dB, covering at least 40–8000 Hz. IEF 2025 by rig.")
            HorizontalDivider()
            Text(if(ms) "Import profil v2.5 / Lab. Nama sama dalam rig sama dilangkau." else "Import v2.5 / Lab profiles. Same name and rig skipped.")
            Row(Modifier.horizontalScroll(rememberScrollState())) {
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
            val smoothed=remember(t) { smoothTarget(t) }
            val ref=remember(rigChoice) { m.reference(rigChoice) }
            val target=remember(ref,smoothed) { ref.mapIndexed { i,v -> v+smoothed[i] } }
            var full by remember(rigChoice) { mutableStateOf(false) }
            var original by remember { mutableStateOf(false) }
            var tuned by remember { mutableStateOf(false) }
            Graph(t.bands())
            if(ref.isNotEmpty()) Choices(listOf("Delta vs IEF 2025",if(ms) "FR Penuh" else "Full FR"),if(full) 1 else 0) { full=it==1 }
            if(full) {
                val overlays=mutableListOf<Pair<String,List<Double?>>>("My Sound" to target,"IEF 2025" to ref)
                if(p.rig==rigChoice && p.measured.isNotEmpty()) {
                    Row(Modifier.horizontalScroll(rememberScrollState())) {
                        FilterChip(selected=original,onClick={original=!original},label={Text(if(ms) "Asal IEM" else "Original")})
                        FilterChip(selected=tuned,onClick={tuned=!tuned},label={Text(if(ms) "Talaan IEM" else "Tuned")})
                    }
                    if(original) overlays.add(p.name to p.measured)
                    if(tuned) {
                        val eq=anchor(delta(p.audition(Listen.TUNED)))
                        overlays.add("EQ" to p.measured.mapIndexed { i,d -> d?.plus(eq[i]) })
                    }
                }
                ResponseChart(overlays)
            } else ResponseChart(listOf("Δ My Sound" to smoothed))
            if(target.isNotEmpty()) Button(onClick={export("MySound-$rigChoice",targetText(target))}) {
                Text(if(ms) "Eksport sasaran · Smooth" else "Export target · Smooth")
            }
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
fun Peaks(m:LabModel,ms:Boolean,local:(Band)->Unit) {
    val t=m.profile.draft
    Text(if(ms) "Laras frekuensi, gain dan Q  ·  ${t.peaks.size}/10" else "Adjust frequency, gain and Q  ·  ${t.peaks.size}/10")
    if(t.peaks.isNotEmpty()) {
        Text((if(ms) "Kekuatan Peak & Dip" else "Peak & Dip strength")+"   ${t.strength}%")
        Slider(t.strength.toFloat(),{m.edit(t.copy(strength=it.roundToInt()))},valueRange=0f..100f)
        if(t.active.size>4) Text(if(ms) "Lebih empat penapis aktif. Semak semula dengan muzik." else "Over four active filters. Check with music.")
    }
    t.peaks.forEachIndexed { i,b ->
        fun replace(next:Band) {
            m.edit(t.copy(peaks=t.peaks.toMutableList().apply { set(i,next) }))
        }
        Surface(shape=MaterialTheme.shapes.large) {
            Column(Modifier.padding(14.dp)) {
                Row(verticalAlignment=Alignment.CenterVertically) {
                    Text((if(b.db<0) "Peak" else "Dip")+" ${i+1}  ·  ${b.hz.roundToInt()} Hz",Modifier.weight(1f))
                    Switch(b.enabled,{replace(b.copy(enabled=it))})
                }
                Text("Gain ${b.db} dB    ·    Q ${b.q}    ·    EQ ${t.effective(b)} dB")
                if(t.effective(b)>=3 && b.hz in 6500.0..10500.0 && b.q>=3)
                    Text(if(ms) "Dip sempit. Cuba pasang semula IEM sebelum tambah gain." else "Narrow dip. Re-seat the IEM before adding gain.")
                if(t.effective(b)>0 && b.hz>6000 && t.gains[3]>=2f)
                    Text(if(ms) "Treble dan Dip sama-sama menaikkan julat ini." else "Treble and Dip both boost this range.")
                Slider(value=log2(b.hz).toFloat(),valueRange=log2(20f)..log2(16000f),
                    onValueChange={replace(b.copy(hz=round(2.0.pow(it.toDouble())).coerceIn(20.0,16000.0),verified=false))})
                Slider(value=b.db.toFloat(),valueRange=if(b.db<0) -8f..-1f else 1f..4f,
                    onValueChange={replace(b.copy(db=round(it*4.0)/4,verified=false))})
                Slider(value=b.q.toFloat(),valueRange=if(b.db<0) 3f..10f else 2f..5f,
                    onValueChange={replace(b.copy(q=round(it*10.0)/10,verified=false))})
                Row(Modifier.horizontalScroll(rememberScrollState()),verticalAlignment=Alignment.CenterVertically) {
                    if(b.hz>=6000 && b.db<0) {
                        Checkbox(b.verified,{replace(b.copy(verified=it))})
                        Text("Re-seat ✓")
                    }
                    TextButton(onClick={local(b)}) { Text("Sweep") }
                    TextButton(onClick={m.edit(t.copy(peaks=t.peaks.filterIndexed { j,_ -> j!=i }))}) {
                        Text(if(ms) "Buang" else "Remove")
                    }
                }
            }
        }
    }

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
        Column(Modifier.fillMaxWidth().padding(horizontal=20.dp,vertical=8.dp)) {
            if(m.testing) Button(onClick={m.stopTone()},modifier=Modifier.fillMaxWidth()) { Text(if(ms) "Henti nada" else "Stop tone") }
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()),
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
                Text("Bijak Laras Lab 0.3.4   ·   Kotlin + Rust")
            } else {
                Text(p.name+"   ·   "+p.rig)
                if(m.song!=null) Button(onClick={m.stopTone();if(m.playing) m.player.pause() else m.player.play()},enabled=!m.failed) {
                    Text(if(m.playing) (if(ms) "Jeda" else "Pause") else if(ms) "Main" else "Play")
                }
                if(sheet=="peaks") {
                    Row(verticalAlignment=Alignment.CenterVertically) {
                        Text(if(ms) "Dengar dengan Peak & Dip" else "Listen with Peak & Dip",Modifier.weight(1f))
                        Switch(m.mode==Listen.TUNED,{m.audition(if(it) Listen.TUNED else Listen.NO_PEAKS)})
                    }
                    SweepPanel(m,ms)
                    Button(onClick=close,modifier=Modifier.fillMaxWidth()) { Text(if(ms) "Kembali ke Laras" else "Back to Tune") }
                } else {
                    val titles=if(ms) listOf("Asal","Asas","Talaan") else listOf("Original","Base","Tuned")
                    Row(Modifier.horizontalScroll(rememberScrollState()),horizontalArrangement=Arrangement.spacedBy(8.dp)) {
                        listOf(Listen.ORIGINAL,Listen.BASE,Listen.TUNED).forEachIndexed { i,mode ->
                            FilterChip(selected=m.mode==mode,enabled=mode!=Listen.BASE || p.base.isNotEmpty(),
                                onClick={m.audition(mode)},label={Text(titles[i])})
                        }
                    }
                    var match by remember { mutableIntStateOf(0) }
                    var manual by remember { mutableFloatStateOf(0f) }
                    val level=remember { m.player.volume }
                    val gains=remember(p,m.song) { matchGains(p,m.song?.spectrum.orEmpty()) }
                    DisposableEffect(Unit) { onDispose { m.player.volume=level } }
                    LaunchedEffect(match,manual,m.mode,gains) {
                        val trim=when(match) {
                            0 -> gains[m.mode.ordinal.coerceAtMost(2)]
                            1 -> 1f
                            else -> 10f.pow((if(m.mode==Listen.TUNED) min(0f,manual) else min(0f,-manual))/20)
                        }
                        m.player.volume=level*trim
                    }
                    Text(if(ms) "Padanan kelantangan" else "Loudness matching")
                    Choices(listOf("Auto","Off","Manual"),match) { match=it }
                    if(match==2) {
                        Text("%+.1f dB".format(manual))
                        Slider(manual,{manual=round(it*10)/10},valueRange=-6f..6f)
                    }
                    ProfileChart(p,m.mode,ms)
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
}

@Composable
private fun SongStrip(songs:List<Song>,current:Song,axis:Int,ms:Boolean,select:(Song)->Unit) {
    val scale=androidx.compose.ui.platform.LocalDensity.current.fontScale
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val gap=6.dp
        val cell=(maxWidth-gap*(songs.size-1))/songs.size.coerceAtLeast(1)
        val width=maxOf(cell,(92*scale).dp)
        Row(Modifier.horizontalScroll(rememberScrollState()),horizontalArrangement=Arrangement.spacedBy(gap)) {
            songs.forEachIndexed { index,track ->
                val active=current.uri==track.uri
                val time=track.clips.getOrNull(axis)?.start?.div(1000)
                val status=when {
                    time!=null -> "#${index+1}   ${time/60}:${(time%60).toString().padStart(2,'0')}"
                    else -> (if(ms) "Lagu " else "Track ")+(index+1)+if(track.clips.isNotEmpty()) "  ✓" else ""
                }
                val color=if(active) MaterialTheme.colorScheme.primary else Color(0xffb6bac3)
                Surface(shape=MaterialTheme.shapes.medium,color=if(active) Color(0xff233347) else MaterialTheme.colorScheme.surface,
                    modifier=Modifier.width(width).heightIn(min=50.dp)
                        .selectable(selected=active,role=Role.RadioButton,onClick={select(track)})) {
                    Column(Modifier.padding(horizontal=10.dp,vertical=6.dp)) {
                        Text(status,fontSize=11.sp,color=color,fontWeight=FontWeight.SemiBold)
                        Text(track.name,fontSize=12.sp,maxLines=1,overflow=TextOverflow.Ellipsis)
                    }
                }
            }
        }
    }
}
