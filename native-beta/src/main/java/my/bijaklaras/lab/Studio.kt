package my.bijaklaras.lab

import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale
import kotlin.math.*

val flat = listOf(0f,0f,0f,0f)
val ranges = listOf(-6f..5f,-3f..3f,-3.5f..3.5f,-5f..6f)
val rigs = listOf("BK-5128","IEC-711","OTHER")
private val axes = listOf("bass","body","vocal","treble")

data class Band(val hz:Double, val db:Double, val q:Double, val kind:String="PK", val verified:Boolean=false,val enabled:Boolean=true) {
    init {
        require(hz in 20.0..20000.0 && db in -30.0..12.0 && q in 0.1..30.0)
        require(kind in listOf("PK","LSC","HSC"))
    }
    val code get() = when(kind) { "LSC" -> 0; "HSC" -> 3; else -> 1 }
    // Bilinear RBJ response for graph and fitting, referenced to 48 kHz.
    fun response(f:Double):Double {
        val x = tan(PI*f/48000)/tan(PI*hz/48000)
        return responseAtRatio(x, 10.0.pow(db/40))
    }
    internal fun responseAtRatio(x:Double,a:Double):Double {
        val t = x*x
        val u = t/(q*q)
        val p = (1-t).pow(2)
        val l = (a-t).pow(2)+a*u
        val h = (1-a*t).pow(2)+a*u
        return 10*log10(when(code) {
            0 -> a*a*l/h
            3 -> a*a*h/l
            else -> (p+u*a*a)/(p+u/(a*a))
        })
    }
    fun json() = JSONObject().put("fc",hz).put("gain",db).put("q",q).put("type",kind).put("reSeatVerified",verified).put("enabled",enabled)
}

data class Tune(val gains:List<Float> = flat, val peaks:List<Band> = emptyList(),val strength:Int=100) {
    init { require(strength in 0..100 && gains.size==4 && gains.indices.all { gains[it] in ranges[it] } && peaks.size<=10) }
    // Keep original edits intact. Scale only the active Layer B response.
    fun effective(b:Band):Double = when {
        !b.enabled || strength==0 -> 0.0
        strength==100 -> b.db
        else -> floor(b.db*strength/10.0+0.5)/10
    }
    val active get()=peaks.map { it.copy(db=effective(it)) }.filter { it.db!=0.0 }
    fun bands() = listOf(Band(85.0,gains[0].toDouble(),0.707,"LSC"),Band(250.0,gains[1].toDouble(),1.0),
        Band(2000.0,gains[2].toDouble(),0.8),Band(4800.0,gains[3].toDouble(),0.707,"HSC")) + active
    fun json() = JSONObject().apply {
        axes.forEachIndexed { i,key -> put(key,gains[i].toDouble()) }
        put("strength",strength)
        put("cuts",JSONArray(peaks.map { it.json() }))
    }
}
data class Profile(val name:String, val rig:String, val base:List<Band> = emptyList(),
    val draft:Tune = Tune(), val saved:Tune? = null,val measured:List<Double?> = emptyList()) {
    init { require(name.isNotBlank() && name.length<=150 && rig in rigs && base.size<=10) }
    val extra get() = base + draft.active
    val trim get() = extra.sumOf { max(0.0,it.db) }
    fun json() = JSONObject().put("name",name).put("rigType",rig).put("base",JSONArray(base.map { it.json() }))
        .put("measured",JSONArray(measured.map { it ?: JSONObject.NULL })).put("draft",draft.json()).put("saved",saved?.json())
    fun apo() = buildString {
        appendLine("Preamp: -${16+trim} dB")
        (base+draft.bands()).filter { it.db!=0.0 }.forEachIndexed { i,b ->
            appendLine(String.format(Locale.ROOT,"Filter %d: ON %s Fc %.3f Hz Gain %.3f dB Q %.4f",i+1,b.kind,b.hz,b.db,b.q))
        }
    }
}
fun backup(profiles:List<Profile>) = JSONObject().put("app","laras-lab").put("schemaVersion",1)
    .put("profiles",JSONArray(profiles.map { it.json() })).toString()

private fun JSONArray.items() = List(length()) { getJSONObject(it) }
private fun JSONArray.bands(keepMuted:Boolean=false) = items().filter { keepMuted || it.optBoolean("enabled",true) }.map {
    Band(it.getDouble("fc"),it.getDouble("gain"),it.getDouble("q"),it.getString("type"),it.optBoolean("reSeatVerified"),it.optBoolean("enabled",true))
}
private fun JSONObject.tune(b:JSONArray=getJSONArray("cuts")):Tune {
    require(optString("schema")!="v1_4slider")
    return Tune(axes.map { if (it=="body" && !has(it)) 0f else getDouble(it).toFloat() },b.bands(true),optInt("strength",100))
}
fun restore(text:String):List<Profile> {
    val root = JSONObject(text)
    require(root.getInt("schemaVersion")==1)
    val lab = root.getString("app")=="laras-lab"
    require(lab || root.getString("app")=="bijak-laras")
    val data = if(lab) root else root.getJSONObject("data")
    val sessions = if(lab) emptyMap() else data.getJSONArray("sessions").items()
        .filter { it.optDouble("qualityWeight",1.0)>0 }.groupBy { it.getString("iemId") }
    return data.getJSONArray(if(lab) "profiles" else "iems").items().map { o ->
        val rig = o.getString("rigType")
        val name = o.getString("name")
        if(lab) Profile(name,rig,o.getJSONArray("base").bands(),o.getJSONObject("draft").tune(),o.optJSONObject("saved")?.tune(),o.samples())
        else {
            val s = sessions[o.getString("id")]?.filter { it.getString("rigType")==rig }?.maxByOrNull { it.getLong("confirmedAt") }
            Profile(name,rig,o.getJSONArray("layer0Filters").bands(),
                o.getJSONObject("draftLayerA").tune(o.getJSONArray("draftLayerB")),
                s?.let { it.getJSONObject("layerA").tune(it.getJSONArray("layerB")) },o.measurement(rig))
        }
    }.also { require(it.size in 1..100) }
}

// Only one confirmed vote per named IEM. Never transfer the device correction.
fun personal(all:List<Profile>,rig:String):Pair<Int,Tune> {
    val votes = all.filter { it.rig==rig && it.saved!=null }.distinctBy { it.name.trim().lowercase() }.map { it.saved!! }
    if(votes.isEmpty()) return 0 to Tune()
    val groups = mutableListOf<MutableMap<Int,Band>>()
    votes.flatMapIndexed { i,t -> t.active.filter { it.db<0 && it.kind=="PK" && (it.hz<6000 || it.verified) }.map { i to it } }
        .sortedBy { it.second.hz }.forEach { (i,b) ->
            val cluster = groups.lastOrNull()
            if(cluster==null || log2(b.hz/cluster.values.first().hz)>1.0/6) groups.add(mutableMapOf(i to b))
            else if(i !in cluster) cluster[i]=b
        }
    val shared = groups.filter { it.size>=2 }.sortedByDescending { it.size }.take(10).map { group ->
        val v = group.values
        Band(v.map { it.hz }.average(),v.map { it.db }.average(),v.map { it.q }.average())
    }
    return votes.size to Tune(List(4) { i -> votes.map { it.gains[i] }.average().toFloat() },shared)
}

enum class Listen { ORIGINAL, BASE, TUNED, NO_PEAKS }

fun Profile.audition(mode:Listen):List<Band> = when(mode) {
    Listen.ORIGINAL -> emptyList()
    Listen.BASE -> base
    Listen.TUNED -> base + draft.bands()
    Listen.NO_PEAKS -> base + draft.bands().take(4)
}

// Keep the same bank order, histories and trim when switching preview modes.
fun Profile.monitor(mode:Listen):Pair<List<Float>,List<Band>> {
    val macros = if(mode==Listen.TUNED || mode==Listen.NO_PEAKS) draft.gains else flat
    return macros to extra.mapIndexed { i,b ->
        if(mode==Listen.TUNED || (mode!=Listen.ORIGINAL && i<base.size)) b else b.copy(db=0.0)
    }
}
