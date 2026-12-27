function minimizeToTray(event, window, trayAvailable, quitting) {
  if (quitting) return false;
  event.preventDefault();
  if (trayAvailable) window.hide();
  else window.minimize();
  return true;
}

module.exports = { minimizeToTray };
