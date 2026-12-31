package my.bijaklaras.lab

import android.view.HapticFeedbackConstants
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.focusable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.input.key.*
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlin.math.roundToInt

@Composable
internal fun TuningControl(axis:Int,label:String,low:String,high:String,value:Float,
    enabled:Boolean,ms:Boolean,change:(Float)->Unit) {
    val scale=remember(axis) { ControlScale(ranges[axis]) }
    val view=LocalView.current
    val ink=MaterialTheme.colorScheme.onSurface
    val accent=MaterialTheme.colorScheme.primary
    val quiet=Color(0xffa9adb6)
    val reset=if(ms) "Set semula" else "Reset"
    var dragging by remember { mutableStateOf(false) }
    var focused by remember { mutableStateOf(false) }
    val radius by animateFloatAsState(if(dragging) 15f else 13f,tween(90),label="thumb")
    val applyValue by rememberUpdatedState<(Float)->Unit> { next ->
        if(enabled && next!=value) {
            if(next==0f) view.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
            change(next)
        }
    }
    Row(verticalAlignment=Alignment.CenterVertically,modifier=Modifier.fillMaxWidth()) {
        Text(label,Modifier.weight(1f),fontWeight=FontWeight.SemiBold,fontSize=17.sp)
        TextButton(onClick={applyValue(0f)},enabled=enabled && value!=0f,
            modifier=Modifier.heightIn(min=48.dp).semantics { contentDescription="$reset $label" },
            contentPadding=PaddingValues(horizontal=8.dp,vertical=0.dp)) {
            Text("↺  $reset",fontSize=12.sp)
        }
    }
    // Separate horizontal drags from page scroll. A double tap never commits
    // the first tap, so the gain cannot briefly jump to the tapped endpoint.
    Canvas(Modifier.fillMaxWidth().height(48.dp)
        .semantics {
            contentDescription=label
            stateDescription=when { value<0 -> low; value>0 -> high; else -> "Neutral" }
            progressBarRangeInfo=ProgressBarRangeInfo(value,ranges[axis],
                ((ranges[axis].endInclusive-ranges[axis].start)*4).roundToInt()-1)
            if(enabled) setProgress { next -> applyValue(scale.snap(next));true } else disabled()
        }
        .onFocusChanged { focused=it.isFocused }
        .onKeyEvent { event ->
            if(!enabled || event.type!=KeyEventType.KeyDown) false else {
                when(event.key) {
                    Key.DirectionLeft,Key.DirectionDown -> applyValue(scale.snap(value-0.25f))
                    Key.DirectionRight,Key.DirectionUp -> applyValue(scale.snap(value+0.25f))
                    Key.MoveHome,Key.Zero -> applyValue(0f)
                    else -> return@onKeyEvent false
                }
                true
            }
        }
        .focusable(enabled)
        .pointerInput(axis,enabled) {
            if(enabled) detectTapGestures(
                onDoubleTap={applyValue(0f)},
                onTap={scale.fromTouch(it.x,size.width.toFloat(),16.dp.toPx())?.let(applyValue)})
        }
        .pointerInput(axis,enabled) {
            if(enabled) try {
                detectHorizontalDragGestures(
                    onDragStart={dragging=true},
                    onDragEnd={dragging=false},onDragCancel={dragging=false}) { touch,_ ->
                    touch.consume()
                    scale.fromTouch(touch.position.x,size.width.toFloat(),16.dp.toPx())?.let(applyValue)
                }
            } finally { dragging=false }
        }) {
        val edge=16.dp.toPx()
        val x=edge+(size.width-2*edge)*scale.position(value)
        val y=center.y
        val at=Offset(x,y)
        val paper=ink.copy(alpha=if(enabled) 1f else 0.42f)
        drawLine(Color(0xff393b43),Offset(edge,y),Offset(size.width-edge,y),6.dp.toPx(),StrokeCap.Round)
        if(value!=0f) drawLine(paper,center,at,6.dp.toPx(),StrokeCap.Round)
        drawLine(ink.copy(alpha=0.55f),center.copy(y=y-7.dp.toPx()),center.copy(y=y+7.dp.toPx()),2.dp.toPx())
        drawCircle(if(focused || dragging) accent.copy(alpha=0.32f) else Color(0xff17181d),(radius+3).dp.toPx(),at)
        drawCircle(paper,radius.dp.toPx(),at)
        drawCircle(if(enabled) Color(0xff32669a) else quiet,3.dp.toPx(),at)
    }
    Row(Modifier.fillMaxWidth().padding(bottom=10.dp)) {
        listOf(low,"Neutral",high).forEachIndexed { i,text ->
            val selected=when(i) { 0 -> value<0; 1 -> value==0f; else -> value>0 }
            val color by animateColorAsState(if(selected && enabled) accent else quiet,tween(120),label="axis")
            Text(text,Modifier.weight(1f),color=color,fontSize=12.sp,
                fontWeight=if(selected) FontWeight.SemiBold else FontWeight.Normal,
                textAlign=when(i) { 0 -> TextAlign.Start; 1 -> TextAlign.Center; else -> TextAlign.End })
        }
    }
}
