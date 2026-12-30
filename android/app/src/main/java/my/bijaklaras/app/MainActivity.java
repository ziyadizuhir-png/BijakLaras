package my.bijaklaras.app;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(AudioGuardPlugin.class);
        registerPlugin(ExportFilesPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
