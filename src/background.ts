// Opening the panel from the click handler (rather than openPanelOnActionClick) keeps
// the click as the gesture that grants activeTab for the page.
chrome.action.onClicked.addListener((tab) => {
  if (tab.id === undefined) return;
  void chrome.sidePanel.open({ windowId: tab.windowId });
  chrome.runtime.sendMessage({ type: "activated", tabId: tab.id }).catch(() => { /* the panel is still opening */ });
});
