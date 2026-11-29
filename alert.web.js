// Desktop: react-native-web's Alert does nothing, so alerts become native dialogs.
// Same call as React Native's: Alert.alert(title, message, [{ text, style, onPress }]).
export const Alert = {
  alert(title, message, buttons) {
    const list = Array.isArray(buttons) && buttons.length ? buttons.slice() : [{ text: 'OK' }];
    // closing the dialog (Esc) must never run one of the real choices, so give it a "Cancel" of its own
    if (list.length > 1 && !list.some((b) => b.style === 'cancel')) list.push({ text: 'Cancel', style: 'cancel' });
    const d = typeof window !== 'undefined' ? window.desktop : null;
    const ask = d && d.dialog
      ? d.dialog.message({ title: String(title || ''), message: String(message || ''), buttons: list.map((b) => ({ text: b.text || 'OK', style: b.style })) })
      : Promise.resolve().then(() => {
        const ok = list.length < 2 || window.confirm([title, message].filter(Boolean).join('\n\n'));
        return ok ? list.findIndex((b) => b.style !== 'cancel') : list.findIndex((b) => b.style === 'cancel');
      });
    ask.then((i) => { const b = list[i]; if (b && b.onPress) b.onPress(); }).catch(() => {});
  },
};
