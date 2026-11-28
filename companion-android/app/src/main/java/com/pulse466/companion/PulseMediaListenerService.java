package com.pulse466.companion;

import android.service.notification.NotificationListenerService;

public class PulseMediaListenerService extends NotificationListenerService {
    @Override
    public void onListenerConnected() {
        super.onListenerConnected();
        BluetoothBridgeService.notifyMediaSessionChanged();
    }
}
