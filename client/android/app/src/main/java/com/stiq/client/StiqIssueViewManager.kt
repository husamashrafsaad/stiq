package com.stiq.client

import com.facebook.react.uimanager.SimpleViewManager
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.annotations.ReactProp

/**
 * ViewManager for {@link StiqIssueView}, exposed to JS as the native component "StiqIssueView".
 *
 * Props: `issueId` (which stored+encrypted bundle to render) and `entry` (document within the zip,
 * default index.html). Direct events: `onReady`, `onClose` (native pull-down exit), `onError`.
 */
class StiqIssueViewManager : SimpleViewManager<StiqIssueView>() {
  override fun getName(): String = REACT_CLASS

  override fun createViewInstance(context: ThemedReactContext): StiqIssueView = StiqIssueView(context)

  @ReactProp(name = "issueId")
  fun setIssueId(view: StiqIssueView, issueId: String?) {
    view.setIssue(issueId)
  }

  @ReactProp(name = "entry")
  fun setEntry(view: StiqIssueView, entry: String?) {
    view.setEntry(entry)
  }

  override fun getExportedCustomDirectEventTypeConstants(): Map<String, Any> =
    mapOf(
      "onReady" to mapOf("registrationName" to "onReady"),
      "onClose" to mapOf("registrationName" to "onClose"),
      "onError" to mapOf("registrationName" to "onError"),
    )

  override fun onDropViewInstance(view: StiqIssueView) {
    view.destroy()
    super.onDropViewInstance(view)
  }

  companion object {
    const val REACT_CLASS = "StiqIssueView"
  }
}
