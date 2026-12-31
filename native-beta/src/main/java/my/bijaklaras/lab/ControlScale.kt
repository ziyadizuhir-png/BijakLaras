package my.bijaklaras.lab

import kotlin.math.abs
import kotlin.math.round

// Equal screen space on either side of zero, independent of the dB limits.
internal class ControlScale(private val bounds:ClosedFloatingPointRange<Float>) {
    init { require(bounds.start<0 && bounds.endInclusive>0) }

    fun position(value:Float):Float {
        val span=if(value<0) -bounds.start else bounds.endInclusive
        return (0.5f+value/(2*span)).coerceIn(0f,1f)
    }

    fun fromTouch(x:Float,width:Float,inset:Float):Float? {
        if(width<=2*inset || !x.isFinite()) return null
        val signed=((x-inset)/(width-2*inset)).coerceIn(0f,1f)*2-1
        return snap(signed*(if(signed<0) -bounds.start else bounds.endInclusive))
    }

    fun snap(value:Float):Float {
        if(!value.isFinite() || abs(value)<0.15f) return 0f
        return (round(value*4)/4).coerceIn(bounds)
    }
}

internal fun resetAxis(values:List<Float>,axis:Int)=values.mapIndexed { i,v -> if(i==axis) 0f else v }
