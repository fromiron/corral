try {
  const saved = JSON.parse(localStorage.getItem('corral:workbench:v1') ?? 'null');
  const theme = saved?.version === 1 ? saved.theme : null;
  if (theme === 'light' || theme === 'dark') document.documentElement.classList.add(theme);
} catch {}
