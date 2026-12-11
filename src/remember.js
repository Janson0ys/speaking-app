// Yes-or-no notes kept on the device between visits, such as "this model has run here before".
export const remembered = (key) => {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
};

export const remember = (key, on) => {
  try {
    if (on) localStorage.setItem(key, "1");
    else localStorage.removeItem(key);
  } catch {
    // without storage every visit simply starts as a first one
  }
};
