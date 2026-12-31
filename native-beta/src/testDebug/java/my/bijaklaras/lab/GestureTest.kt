package my.bijaklaras.lab

import androidx.compose.foundation.layout.*
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk=[34])
class GestureTest {
    @get:Rule val compose=createComposeRule()
    private val changes=mutableListOf<Float>()

    private fun mount(enabled:Boolean=true) {
        compose.setContent {
            CompositionLocalProvider(LocalDensity provides Density(1f,1.3f)) {
                MaterialTheme {
                    Column(Modifier.width(260.dp)) {
                        var gain by remember { mutableFloatStateOf(-2f) }
                        TuningControl(0,"Bass","Ringan","Padat",gain,enabled,true) {
                            changes.add(it)
                            gain=it
                        }
                    }
                }
            }
        }
    }
    @Test fun doubleTapResetsWithoutTransientBoost() {
        mount()
        compose.onNodeWithContentDescription("Bass").performTouchInput {
            doubleClick(Offset(width*0.85f,center.y))
        }
        compose.waitForIdle()
        assertEquals(listOf(0f),changes)
    }
    @Test fun dragAndReset() {
        mount()
        compose.onNodeWithContentDescription("Bass").performTouchInput {
            swipe(Offset(width*0.3f,center.y),Offset(width*0.95f,center.y),300)
        }
        compose.waitForIdle()
        assertTrue(changes.last()>0f)
        compose.onNodeWithText("↺  Set semula").performClick()
        compose.waitForIdle()
        assertEquals(0f,changes.last(),0f)
    }
    @Test fun bypassBlocksTouch() {
        mount(false)
        compose.onNodeWithContentDescription("Bass").performTouchInput { swipeRight() }
        compose.waitForIdle()
        assertTrue(changes.isEmpty())
    }
}
