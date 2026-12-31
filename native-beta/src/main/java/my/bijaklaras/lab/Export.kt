package my.bijaklaras.lab

import android.content.*
import android.net.Uri
import android.os.Build
import android.provider.MediaStore

fun Context.export(name:String,text:String,uri:Uri?) {
    fun write(target:Uri) {
        contentResolver.openOutputStream(target,"wt")!!.bufferedWriter().use { it.write(text) }
    }
    if(uri!=null) return write(uri)
    check(Build.VERSION.SDK_INT>=29)
    val values=ContentValues().apply {
        put(MediaStore.Downloads.DISPLAY_NAME,name)
        put(MediaStore.Downloads.MIME_TYPE,if(name.endsWith(".json")) "application/json" else "text/plain")
        put(MediaStore.Downloads.RELATIVE_PATH,"Download/BijakLaras")
        put(MediaStore.Downloads.IS_PENDING,1)
    }
    val dest=contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI,values)!!
    try {
        write(dest)
        values.clear()
        values.put(MediaStore.Downloads.IS_PENDING,0)
        check(contentResolver.update(dest,values,null,null)==1)
    } catch(e:Exception) { contentResolver.delete(dest,null,null); throw e }
}
