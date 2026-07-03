package com.stiq.client

import android.view.ActionMode
import android.view.View
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.views.view.ReactViewGroup

/**
 * A ReactViewGroup that suppresses the Android text-selection ActionMode — the floating
 * Cut/Copy/Paste/Translate toolbar (the "CAB") — for every descendant view.
 *
 * WHY a parent view: a child View's `startActionMode()` is dispatched up the hierarchy via the
 * parent's `startActionModeForChild()` (View.startActionMode → parent.startActionModeForChild).
 * By overriding BOTH overloads here to return null, the OS toolbar can never be created for the
 * rich-text editor WebView nested inside — even for `contenteditable` content, where the WebView's
 * own `menuItems` override is unreliable (react-native-webview issue #3774, and RNCWebView only
 * overrides the 2-arg `startActionMode`). Intercepting at an ancestor catches every path because the
 * default `startActionModeForChild` propagates upward until someone overrides it.
 *
 * This is the WebView-equivalent of how native apps replace the selection toolbar (Telegram et al.
 * use `setCustomSelectionActionModeCallback` on their EditTexts — not available for a WebView).
 *
 * Text stays fully selectable (the drag handles still work); only the toolbar is gone. Our in-editor
 * bubble (Copy/Cut/Paste + formatting) replaces it.
 */
class NoCabView(context: ThemedReactContext) : ReactViewGroup(context) {
  override fun startActionModeForChild(originalView: View?, callback: ActionMode.Callback?): ActionMode? = null

  override fun startActionModeForChild(
    originalView: View?,
    callback: ActionMode.Callback?,
    type: Int,
  ): ActionMode? = null
}
