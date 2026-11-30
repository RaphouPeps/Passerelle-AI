// Service worker : ouvre le panneau latéral au clic sur l'icône
// et ajoute un menu contextuel « Expliquer avec Passerelle » sur le texte sélectionné.
// Rappel : pas de DOM ni de LanguageModel ici, tout le travail IA se fait dans le side panel.

chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch((e) => console.error(e));

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: "rc-check-selection",
    title: "Expliquer avec Passerelle",
    contexts: ["selection"],
  });
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== "rc-check-selection") return;
  // Ouvrir le panneau (doit se faire directement dans le geste utilisateur)
  await chrome.sidePanel.open({ windowId: tab.windowId });
  // Stocker la sélection : le panneau la récupère via chrome.storage.onChanged
  await chrome.storage.session.set({
    pendingSelection: { text: info.selectionText, url: tab.url, title: tab.title, at: Date.now() },
  });
});
