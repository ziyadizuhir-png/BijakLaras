package my.bijaklaras.lab

import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.media3.common.util.UnstableApi
import kotlin.math.*

@Composable
fun ResponseChart(lines:List<Pair<String,List<Double?>>>) {
    val colors=listOf(MaterialTheme.colorScheme.primary,Color(0xffefcd89),Color(0xffa8b0ba),Color(0xff88d9ba))
    var index by remember { mutableIntStateOf(271) }
    val points=lines.flatMap { it.second.filterNotNull() }
    val top=max(6.0,ceil((points.maxOrNull() ?: 0.0)/3)*3)
    val bottom=min(-6.0,floor((points.minOrNull() ?: 0.0)/3)*3)
    Surface(shape=MaterialTheme.shapes.extraLarge) {
        Column(Modifier.fillMaxWidth().padding(16.dp),verticalArrangement=Arrangement.spacedBy(6.dp)) {
            Text("${gridHz[index].roundToInt()} Hz",style=MaterialTheme.typography.titleLarge)
            lines.forEachIndexed { i,(name,values) ->
                Text(name+"    "+(values.getOrNull(index)?.let { "%+.2f dB".format(it) } ?: "—"),color=colors[i],fontSize=13.sp)
            }
            Canvas(Modifier.fillMaxWidth().height(175.dp)
                .pointerInput(Unit) { detectTapGestures { index=(it.x/size.width*479).roundToInt().coerceIn(0,479) } }
                .pointerInput(Unit) { detectDragGestures { change,_ ->
                    change.consume()
                    index=(change.position.x/size.width*479).roundToInt().coerceIn(0,479)
                } }) {
                fun x(f:Double)=size.width*(log10(f/20)/3).toFloat()
                fun y(db:Double)=size.height*((top-db)/(top-bottom)).toFloat()
                for(f in listOf(20,30,40,50,60,80,100,200,300,400,500,600,800,1000,2000,3000,4000,5000,6000,8000,10000,20000)) {
                    val u=x(f.toDouble())
                    drawLine(Color.White.copy(alpha=if(f%1000==0) 0.14f else 0.07f),Offset(u,0f),Offset(u,size.height))
                }
                for(db in bottom.toInt()..top.toInt() step 3) {
                    val v=y(db.toDouble())
                    drawLine(Color.White.copy(alpha=if(db==0) 0.4f else 0.1f),Offset(0f,v),Offset(size.width,v))
                }
                for(k in lines.indices.reversed()) {
                    var last:Offset?=null
                    lines[k].second.forEachIndexed { i,value ->
                        val next=value?.let { Offset(x(gridHz[i]),y(it)) }
                        if(next!=null) last?.let { drawLine(colors[k],it,next,if(k==0) 2.dp.toPx() else 1.dp.toPx()) }
                        last=next
                    }
                }
                val u=x(gridHz[index])
                drawLine(Color.White.copy(alpha=0.45f),Offset(u,0f),Offset(u,size.height))
                lines.forEachIndexed { i,line -> line.second.getOrNull(index)?.let { drawCircle(colors[i],4.dp.toPx(),Offset(u,y(it))) } }
            }
            Row(Modifier.fillMaxWidth(),horizontalArrangement=Arrangement.SpaceBetween) {
                listOf("20","200","2k","20k Hz").forEach { Text(it,fontSize=12.sp) }
            }
        }
    }
}

@UnstableApi
@Composable
fun ProfileChart(p:Profile,mode:Listen,ms:Boolean) {
    var full by remember(p.name,p.rig) { mutableStateOf(p.measured.isNotEmpty()) }
    val eq=remember(p,mode) { delta(p.audition(mode)) }
    if(p.measured.isNotEmpty()) Choices(listOf("Δ EQ",if(ms) "FR penuh" else "Full FR"),if(full) 1 else 0) { full=it==1 }
    if(full && p.measured.isNotEmpty()) {
        val normalized=anchor(eq)
        ResponseChart(listOf((if(ms) "Pratonton" else "Preview") to p.measured.mapIndexed { i,d -> d?.plus(normalized[i]) },
            (if(ms) "Asal" else "Original") to p.measured))
    } else ResponseChart(listOf("Δ EQ · 48 kHz" to eq))
}
