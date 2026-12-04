try {
  const theme = JSON.parse(localStorage.getItem('corral:workbench:v1') ?? 'null')?.theme;
  if (theme === 'light' || theme === 'dark') document.documentElement.classList.add(theme);
} catch {}
