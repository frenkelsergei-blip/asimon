"use strict";

(() => {
  const app = document.getElementById("between");
  const path = location.pathname.replace(/\/$/, "");
  const tv = path.endsWith("/tv");
  const duelModes = ["grid", "confidence", "timeline"];
  const directGame = path.slice(1);
  const landing = ["games", "who", "auction", ...duelModes].includes(directGame) ? directGame : "between";
  const gameNames = { between: "בין לבין", who: "מי אני?", grid: "שלוש בשורה", confidence: "כמה אתם בטוחים?",
    timeline: "מכונת הזמן", auction: "מכרז ידע" };
  const duelDescriptions = {
    grid: "משחק לשני שחקנים בלבד (או נגד המחשב). בוחרים משבצת ועונים על שאלה. שלושה סימנים ברצף מנצחים.",
    confidence: "מסמנים את התשובות שנראות נכונות. כל פגיעה שווה נקודה, כל טעות מורידה נקודה.",
    timeline: "מסדרים ארבעה אירועים מלמעלה (הכי ישן) למטה (הכי חדש). כל זוג בסדר הנכון שווה נקודה.",
    auction: "מעלים את ההצעה לפי התור. רק השחקן שבתור יכול לאתגר את בעל ההצעה המובילה. פתחו חדר כשכולם יכולים לשמוע זה את זה."
  };
  const instructions = {
    between: "מנחשים מספר ובוחרים טווח. טווח צר מזכה ביותר נקודות.",
    who: "בחדר שואלים בקול במשך דקה. לבד או מול יריב מזהים לפי רמזים ב־24 שניות.",
    grid: "שניים או נגד המחשב · ענו נכון כדי לתפוס שלוש משבצות ברצף.",
    confidence: "סמנו תשובות נכונות. כל טעות מורידה נקודה.",
    timeline: "סדרו ארבעה אירועים מהישן לחדש. כל זוג בסדר הנכון שווה נקודה.",
    auction: "מציעים כמה תשובות תוכלו לתת ב־20 שניות. משחקים בקול באותו חדר או בשיחה."
  };
  const gameCovers = [
    { mode: "between", title: "/asimon-between-cover-title.webp", art: "/asimon-between-cover-art.webp" },
    { mode: "who", title: "/asimon-who-cover-title.webp", art: "/asimon-who-cover-art.webp" },
    { mode: "grid", faces: ["frog", "robot", "boy"] },
    { mode: "confidence", faces: ["grandma", "cat", "beanie"] },
    { mode: "timeline", faces: ["astro", "grandpa", "fox"] },
    { mode: "auction", faces: ["girl", "beard", "owl"] }
  ];
  const query = new URLSearchParams(location.search);
  const codeOf = value => String(value || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 4);
  let roomCode = codeOf(query.get("room"));
  let screen = roomCode ? "join" : "home";
  let session = { google: false, profile: null, shareOrigin: location.origin };
  let model = null;
  let seat = tv ? null : readSeat();
  let selectedGame = landing === "games" ? gameCovers[0].mode : "";
  let duelRequest = null;
  const picks = new Set();
  let timelineOrder = [];
  let timelineDrag = null;
  let timelineSelection = null;
  let draft = { name: "", face: "", guess: "", tier: null, topic: "" };
  let busy = false;
  let error = query.get("auth") === "failed" ? "לא הצלחנו להתחבר עם Google. אפשר לנסות שוב." : "";
  let polling = false;
  let epoch = 0;
  let period = "day";
  let leaderMode = selectedGame || landing;
  let data = null;
  let dataRequest = 0;
  const leaderCache = new Map();
  let clockOffset = 0;
  let replayKey = "";
  let version = "";
  const tiers = ["צר", "בינוני", "רחב"];
  const scoreByTier = [3, 2, 1];
  const corner = ["narrow", "medium", "wide"];
  const illustratedTopics = new Set(["israel", "food", "nature", "space", "sports", "culture", "inventions", "room"]);
  const topicIllustrations = { music: "culture", series: "culture", gaming: "inventions" };
  const errors = {
    no_room: "החדר לא נמצא. כדאי לבדוק את הקוד.", no_seat: "המקום בחדר פג.",
    room_full: "החדר מלא. אפשר לפתוח חדר חדש.", grid_full: "שלוש בשורה מיועד לשני שחקנים בלבד. אפשר לצרף עד שני שחקנים לחדר.", already_started: "המשחק כבר התחיל.",
    name_taken: "הכינוי כבר בשימוש בחדר הזה.", already_joined: "החשבון כבר מחובר לחדר הזה.",
    need_2: "צריך לפחות שני שחקנים כדי להתחיל.", host_only: "רק מי שמארח יכול לבצע את הפעולה הזאת.",
    chooser_only: "בחירת הנושא עוברת לפי התור.", wrong_phase: "הסיבוב כבר התקדם.",
    guess_invalid: "מזינים מספר שלם ובוחרים טווח.", profile_invalid: "צריך לבחור כינוי ודמות.",
    mode_invalid: "המשחק הזה אינו זמין.",
    duel_invalid: "הבחירה אינה תקפה. אפשר לבחור שוב.", locked: "התשובה כבר ננעלה.",
    busy: "כל החדרים תפוסים כרגע. אפשר לנסות שוב בעוד רגע.",
    slow_down: "אפשר לנסות לפתוח חדר נוסף בעוד כמה דקות.", sign_in: "כדי לפתוח פרופיל, מתחברים עם Google.",
    network: "החיבור נקטע לרגע. מנסים להתחבר שוב."
  };

  function readSeat() {
    try { return JSON.parse(sessionStorage.getItem("between-seat")); }
    catch { return null; }
  }

  function keepSeat(value) {
    seat = value;
    try {
      if (value) sessionStorage.setItem("between-seat", JSON.stringify(value));
      else sessionStorage.removeItem("between-seat");
    } catch { /* the current tab still has the seat in memory */ }
  }

  const esc = value => String(value ?? "").replace(/[&<>"']/g, char =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
  const numberHTML = value => `<bdi dir="ltr">${esc(value)}</bdi>`;
  const score = value => `<bdi dir="ltr" class="score-delta">${value > 0 ? "+" : value < 0 ? "−" : ""}${Math.abs(value)}</bdi>`;
  const matchCount = count => `${count} ${count === 1 ? "משחק" : "משחקים"}`;
  const token = (className = "") => `<img class="token ${className}" src="/between-token.png" alt="" aria-hidden="true">`;
  const photo = (id, size = 60) => faceSvg(id, size);
  const mark = () => `<span class="brand" role="img" aria-label="אסימון"><img src="/between-logo.png" alt=""><img class="light-brand" src="/between-logo-light.png" alt=""></span>`;
  const button = (id, text, extra = "") => `<button type="button" id="${id}" class="button ${extra}">${text}</button>`;
  const notice = () => error ? `<p class="notice" role="alert">${esc(error)}</p>` : "";
  const range = (guess, width) => [Math.max(0, guess - width), Number(guess) + width];
  const prettyRange = interval => interval ? interval.join("–") : "—";
  const rangePreview = (guess, width) => guess === null ? `±${width}` : prettyRange(range(guess, width));
  const inkRays = () => '<img class="ink-rays" src="/between-ink-rays.png" alt="">';
  const tierArt = index => `<img class="card-corner ${corner[index]}" src="/between-corner-${corner[index]}.png" alt="">
    <img class="card-spark" src="/between-card-star.png" alt="">`;
  const celebratingFace = player => `<span class="celebrating-face facetile" data-face="${esc(player.face)}">${photo(player.face, 128)}</span>`;
  const confetti = () => `<span class="confetti" aria-hidden="true">${Array.from({ length: 16 }, (_, i) =>
    `<i style="--x:${10 + i * 5};--dx:${(i % 5 - 2) * 17}px;--dy:${26 + (i * 13 % 105)}px;--i:${i}"></i>`).join("")}</span>`;

  function withHeader(content, { theme = "lilac", header = "blue", footer = "", back = false, layout = "" } = {}) {
    return `<section class="phone ${theme} ${layout}">
      <header class="mast ${header}">${back ? '<button type="button" class="back" id="back" aria-label="חזרה">→</button>' : ""}${mark()}</header>
      <div class="pane">${content}${notice()}${footer ? `<div class="actions">${footer}</div>` : ""}</div>
    </section>`;
  }

  function googleURL() {
    const params = new URLSearchParams({ from: landing });
    if (screen === "join" && roomCode.length === 4) params.set("room", roomCode);
    return `/api/between/auth/google?${params}`;
  }

  function googleButton() {
    const label = '<img src="/between-google.png" alt="">כניסה עם Google';
    return session.google
      ? `<a class="button light google" href="${googleURL()}">${label}</a>`
      : button("google-unavailable", label, "light google");
  }

  function accountButton() {
    const profile = session.profile;
    return profile ? `<button type="button" id="profile" class="button light player-account" aria-label="הפרופיל שלי">
      ${photo(profile.face, 24)}<bdi>${esc(profile.name)}</bdi></button>` : googleButton();
  }

  function onlineNav() {
    return `<nav class="online-nav" aria-label="פרופיל ודירוג">
      <div class="account">${accountButton()}</div>${button("leaders", "טבלת מובילים", "plain")}</nav>`;
  }

  function homeIntro(title, titleArt, heroArt, tagline) {
    return `<div class="hello">
      <h1 class="title-card"><img src="${titleArt}" alt="${title}"></h1>
      <img class="home-art" src="${heroArt}" alt="">
      <p class="tagline">${tagline}</p>
    </div><div class="home-buttons">${button("duel-quick", "חיפוש יריב")}
      ${button("duel-solo", "משחק לבד", "light")}${button("create", "פתיחת חדר", "light")}
      ${button("join", "הצטרפות בקוד", "plain")}</div>`;
  }

  function home() {
    if (landing === "games") return gamesHome();
    if (duelModes.includes(landing) || landing === "auction") return duelHome(landing);
    const intro = landing === "who"
      ? homeIntro("מי אני?", "/who-title.webp", "/who-home-hero.webp", "בחדר יש דקה לנחש בקול. לבד או מול יריב יש 24 שניות לזהות לפי רמזים.")
      : homeIntro("בין לבין", "/between-title.png", "/between-hero.png", "מנחשים מספר. בוחרים טווח.");
    return withHeader(`${intro}${onlineNav()}<nav class="links">
      <button type="button" id="rules" class="text">איך משחקים?</button><a href="/games">כל המשחקים</a></nav>`,
    { header: "plain-head", layout: "home-screen" });
  }

  function gamesHome() {
    return withHeader(`<h1 class="games-heading"><img src="/asimon-game-picker-title.webp" alt="מה משחקים?"></h1>
      <div class="games-carousel">
      <div class="games-list" role="group" aria-label="בחירת משחק">
        ${gameCovers.map(({ mode, title, art }) => `<button type="button" class="game-cover" data-game="${mode}"
          aria-label="${gameNames[mode]}" aria-pressed="${mode === selectedGame}">
          ${title ? `<img class="game-cover-title" src="${title}" alt=""><img class="game-cover-art" src="${art}" alt="">`
            : `<span class="game-title-sticker">${gameNames[mode]}</span>${gameCoverArt(mode)}`}
          <img class="game-cover-check" src="/asimon-cover-check.webp" alt="">
        </button>`).join("")}
      </div></div>
      <div class="games-pages" role="group" aria-label="מעבר בין משחקים">
        ${gameCovers.map(({ mode }) => `<button type="button" data-game-page="${mode}" aria-label="${gameNames[mode]}"
          aria-current="${mode === selectedGame}"></button>`).join("")}
      </div>
      <div class="games-panel" data-room-only="${selectedGame === "auction"}">
        <p id="game-intro" aria-live="polite">${instructions[selectedGame]}</p>
        <button type="button" class="text game-help" id="rules">איך משחקים?</button>
        <div class="games-actions">
          ${button("duel-quick", "חיפוש יריב")}
          ${button("duel-solo", "משחק לבד", "light")}
          ${button("create", "פתיחת חדר", "light")}
        </div>
        <div class="games-utilities">
          ${button("join", "הצטרפות בקוד", "plain")}
          ${button("leaders", "טבלת מובילים", "plain")}
          <div class="account">${accountButton()}</div>
        </div>
      </div>`,
      { header: "plain-head", layout: "games-screen" });
  }

  function facePicker(selected) {
    return `<div class="face-picker" role="group" aria-labelledby="face-picker-label">${FACES.map(({ id }) =>
      `<button type="button" class="face-choice facetile${selected === id ? " on" : ""}" data-face="${id}" aria-label="${id}" aria-pressed="${selected === id}">${photo(id, 60)}</button>`
    ).join("")}</div>`;
  }

  function codeInput() {
    return `<label for="room-code">קוד חדר</label><div class="code-entry" dir="ltr">
      <div class="code-slots" aria-hidden="true">${Array.from({ length: 4 }, (_, i) =>
        `<span class="code-slot">${roomCode[i] || ""}</span>`).join("")}</div>
      <input id="room-code" class="code-field" minlength="4" maxlength="4" value="${roomCode}"
        spellcheck="false" autocomplete="off" autocapitalize="characters" required>
    </div>`;
  }

  function joinForm() {
    const create = screen === "create";
    const account = session.profile;
    return withHeader(`<form id="seat-form">
      <h1>${create ? "פותחים חדר" : "מצטרפים לחדר"}</h1>
      ${create || landing !== "games" && query.has("room") ? `<p class="pill">${gameNames[selectedGame || landing]}</p>` : ""}
      ${create ? "" : codeInput()}
      ${account ? `<div class="card seat-account">${photo(account.face, 40)}
        <span>משחקים בתור <strong><bdi>${esc(account.name)}</bdi></strong></span></div>` : `
      <label for="nickname">איך קוראים לכם?</label>
      <input id="nickname" maxlength="18" value="${esc(draft.name)}" placeholder="כינוי אקראי" autocomplete="nickname">
      <p class="field-label" id="face-picker-label">בחרו דמות</p>${facePicker(draft.face)}
      <p class="form-hint">אפשר להשאיר את הכינוי והדמות להגרלה.</p>`}
      <button type="submit" class="button" ${busy ? "disabled" : ""}>${create ? "פותחים" : "מצטרפים"}</button>
    </form>${account ? "" : `<div class="account">${googleButton()}</div>`}`, { back: true });
  }

  function joinURL(code, mode) { return `${session.shareOrigin}/${mode}?room=${code}`; }
  function tvURL(code) { return `${session.shareOrigin}/between/tv?room=${code}`; }

  function joinTicket(state) {
    let qr = "";
    try { qr = QR.svg(joinURL(state.code, state.mode), { label: "קוד QR להצטרפות" }); } catch { /* the room code still works */ }
    return `<div class="ticket"><img src="/between-ticket.png" class="ticket-paper" alt="">
      <div class="qr-box">${qr}<small>סריקה להצטרפות</small></div>
      <div class="ticket-code" aria-label="קוד החדר">${numberHTML(state.code)}</div></div>`;
  }

  function roster(state, status = false) {
    return `<div class="roster" data-count="${state.players.length}">${state.players.map((player, i) =>
      `<div class="person card" style="--i:${i}">${photo(player.face)}
        <strong>${esc(player.name)}</strong>${state.phase === "lobby" && player.id === state.me ? "<small>אתם</small>" : ""}${status ? `<span class="status ${player.locked ? "ready" : ""}" role="img" aria-label="${player.locked ? "נעלו" : "חושבים"}"></span>` : ""}
      </div>`).join("")}</div>`;
  }

  function guide(mode) {
    const steps = {
      between: ["בכל תור מישהו בוחר נושא וכולם מנחשים מספר ובוחרים טווח.", "פגיעה בטווח צר שווה 3 נקודות, בבינוני 2 וברחב 1. דיוק מזכה בנקודה נוספת.", "אחרי 10 שאלות הניקוד הגבוה מנצח."],
      who: ["בוחר הדמות בוחר שם ומפעיל בכך את השעון. יש דקה לשאול שאלות כן או לא בקול.", "כולם עונים בקול. רק בוחר הדמות מאשר הצלחה, מחליף דמות בחמש השניות הראשונות ומעביר תור.", "הכי מהירים זוכים בנקודות לפי הדירוג. רמז אישי עולה נקודה מהפרס."],
      grid: ["בתורכם בחרו משבצת לפי נושא בתוך 15 שניות.", "יש 20 שניות לענות. לחיצה שולחת מיד. תשובה נכונה תופסת את המשבצת, אחרת היא נשארת פנויה.", "שלושה סימנים שלכם בשורה, בטור או באלכסון מנצחים."],
      confidence: ["לכולם יש 22 שניות לסמן כמה תשובות ולאשר. אפשר גם לדלג.", "כל בחירה נכונה מוסיפה נקודה וכל טעות מורידה נקודה. תשובה שלא סומנה שווה אפס.", "אחרי 7 שאלות הניקוד הגבוה מנצח."],
      timeline: ["גררו כרטיס או הקישו עליו ואז על היעד. סדרו מהישן למעלה לחדש למטה.", "אשרו בתוך 35 שניות. כל זוג בסדר הנכון שווה נקודה, עד 6 בסיבוב.", "אחרי 5 סיבובים הניקוד הגבוה מנצח."],
      auction: ["משחקים בקול. בתורכם מעלים את ההצעה או מאתגרים את המוביל. אם הזמן נגמר ויש הצעה, האתגר מתחיל אוטומטית.", "למוביל יש 20 שניות לתת את מספר התשובות שהציע. כל תשובה צריכה להיות נכונה ושונה.", "שחקן מחוץ לאתגר מכריע. בשניים המאתגר מכריע. אם המוביל הצליח הוא מקבל נקודה, אחרת המאתגר מקבל אותה. אחרי 8 סיבובים הניקוד הגבוה מנצח."]
    };
    return `<ol class="rule-list">${steps[mode].map(step => `<li>${step}</li>`).join("")}</ol>`;
  }

  function lobby(state) {
    const host = state.players.find(player => player.id === state.host);
    const tooMany = state.mode === "grid" && state.players.length > 2;
    const startLabel = state.mode === "who" ? "מתחילים · בחירת דמות" : "מתחילים";
    return withHeader(`<div class="lobby-title">${inkRays()}<h1 class="title-tag">החדר של ${esc(host?.name)}</h1>${inkRays()}</div>
      ${joinTicket(state)}<p class="pill">${state.players.length === 1 ? "שחקן אחד בחדר" : `${state.players.length} שחקנים בחדר`}</p>${roster(state)}
      <p class="pill">המשחק בחדר · ${gameNames[state.mode]}</p>
      ${state.mode === "grid" ? '<p class="form-hint">שני שחקנים בלבד · מקום אחד לכל סימן (× או ○).</p>' : ""}
      <div class="room-links">
        <div class="invite-actions">
          ${navigator.share ? button("share-join", "שיתוף הזמנה") : ""}
          ${button("copy-join", "העתקת קישור", "light")}
        </div>
        <p class="lobby-intro">${state.mode === "who" ? "בוחרים דמות בסוד. למנחש יש דקה לשאול בקול, והשאר עונים כן או לא." : instructions[state.mode]}</p>
        <details class="lobby-guide"><summary>איך משחקים?</summary>${guide(state.mode)}</details>
        ${duelModes.includes(state.mode) || state.mode === "auction" ? "" : `<details class="tv-menu"><summary>מסך משותף לטלוויזיה</summary><div class="tv-menu-actions">
          <a class="button" href="/between/tv?room=${state.code}" target="_blank" rel="noopener">פתיחת המסך</a>
          ${button("copy-tv", "העתקת קישור", "light")}
        </div></details>`}
      </div><p class="share-result" id="share-result" aria-live="polite"></p>`,
      { theme: "yellow", header: "plain-head", layout: "lobby-screen", footer: state.me === state.host
        ? `<button type="button" class="button" id="start" ${state.players.length < 2 || tooMany ? "disabled" : ""}>${tooMany ? "ממתינים שיישארו שני שחקנים" : state.players.length < 2 ? "מתחילים כשמצטרף עוד שחקן" : startLabel}</button>${button("leave", "יציאה מהחדר", "plain")}`
        : `<p class="form-hint">מחכים שמארח החדר יתחיל</p>${button("leave", "יציאה מהחדר", "plain")}` });
  }

  function whoRules() {
    return withHeader(`<h1>איך משחקים?</h1><ol class="rule-list">
      <li>במשחק לבד או בחיפוש יריב, בוחרים דמות לפי רמזים שנפתחים בהדרגה. ככל שעונים מוקדם יותר, מקבלים יותר נקודות.</li>
      <li>בחדר עם חברים, השחקן הבא בתור בוחר עבורכם דמות מוכרת מתוך 10 שמות. יש לכם דקה לשאול שאלות כן או לא ולנחש בקול. שאר השחקנים רואים את השם. בחמש השניות הראשונות בוחר הדמות יכול להחליף אותה בלי לפגוע בניקוד.</li>
      <li>כשמישהו מנחש נכון, בוחר הדמות לוחץ על ״ניחשו נכון״. אם השעון כבר נגמר, מסמנים אם הניחוש היה בזמן. אישור בשלב הזה נרשם כפתרון ב־60 שניות.</li>
      <li>בסוף הסיבוב מדרגים לפי זמן הפתרון. בשניים רק הראשון מקבל ניקוד. בשלושה שני הראשונים, ומארבעה שחקנים שלושת הראשונים.</li>
      <li>המקומות שווים 3, 2 ו־1 נקודות. רמז פרטי בתור שלכם מוריד נקודה מהניקוד שקיבלתם. בשוויון בזמן, מי שניחש בלי רמז קודם, ואז סדר התורות קובע.</li>
    </ol>`, { back: true });
  }

  const whoTime = elapsed => `${numberHTML((elapsed / 1000).toFixed(1))} שנ׳`;
  const whoTurnResult = turn => turn.elapsed === null ? "לא ניחשו בזמן" : `ניחוש נכון ב־${whoTime(turn.elapsed)}`;

  function whoWinner(state) {
    const winner = state.placements[0];
    if (!winner) return '<h1 class="title-tag">הסיבוב הסתיים</h1>';
    return `<div class="who-celebration card">${confetti()}
      ${celebratingFace(winner)}<div><p>הזמן המהיר בסיבוב · ${whoTime(winner.elapsed)}</p><h1>${esc(winner.name)}</h1>
      ${winner.identity ? `<strong class="who-identity">${esc(winner.identity)}</strong>` : ""}</div></div>`;
  }

  function whoPlacements(state) {
    const results = state.placements.concat(state.missed);
    if (!results.length) return "";
    return `<section class="who-places"><h2>זמני הסיבוב</h2><ol class="card">${results.map(player =>
      `<li>${photo(player.face, 32)}<span><strong>${player.place ? `${player.place}. ` : ""}${esc(player.name)}${player.id === state.me ? " · אתם" : ""}</strong>
        ${player.identity ? `<small>הדמות: ${esc(player.identity)}</small>` : ""}<small>${player.elapsed === null ? "לא ניחשו בזמן" : whoTime(player.elapsed)}${player.hinted ? ` · רמז (${score(-1)} נק׳ מהפרס)` : ""}</small>
      </span><b class="earned">${score(player.points ?? 0)} נק׳</b></li>`).join("")}</ol></section>`;
  }

  function whoTurnHeader(state) {
    return `<div class="who-turn-bar"><span class="pill">סיבוב ${numberHTML(state.round)} · תור ${numberHTML(state.turn.number)} מתוך ${numberHTML(state.turn.total)}</span>
      ${state.phase === "who-active" ? '<span class="pill who-clock" data-clock></span>' : ""}</div>`;
  }

  function whoCard(turn, own) {
    if (!turn.identity) {
      return `<div class="who-card who-own"><img class="who-card-paper" src="/who-card-back.webp" alt="">
        <span class="who-own-label">${own ? "הקלף שלך" : `הקלף של ${esc(turn.name)}`}</span></div>`;
    }
    return `<div class="who-card"><img class="who-card-paper" src="/who-card-front.webp" alt="">
      <div class="who-owner">${photo(turn.face, 88)}<strong>${esc(turn.name)}</strong></div>
      <strong class="who-identity${turn.identity.length > 17 ? " who-identity-long" : ""}">${esc(turn.identity)}</strong></div>`;
  }

  function whoScreen(state) {
    const isHost = state.host === state.me;
    if (state.phase === "who-reveal") return withHeader(`<p class="pill">סיבוב ${numberHTML(state.round)}</p>${whoWinner(state)}
      ${whoPlacements(state)}${matchReward(state)}<section class="score-section"><h2>ניקוד מצטבר</h2>${standings(state)}</section>`,
      { theme: "yellow", header: "plain-head", layout: "who-screen", footer: isHost
        ? `${button("who-next", "מחלקים קלפים חדשים")}${button("who-lobby", "חזרה ללובי", "light")}`
        : `<p class="form-hint">מחכים לחלוקה הבאה</p>${button("leave", "יציאה מהחדר", "plain")}` });
    const { turn } = state;
    const own = turn.id === state.me;
    const result = state.phase === "who-turn-result";
    const judge = esc(state.players.find(p => p.id === turn.chooser)?.name);
    const judging = turn.chooser === state.me;
    let title = own ? "התור שלך" : `התור של ${esc(turn.name)}`;
    let guidance = "";
    let controls = "";
    if (result) {
      title = `${esc(turn.name)} · ${whoTurnResult(turn)}`;
      guidance = turn.elapsed === null ? "הדמות הנכונה מופיעה בקלף. 0 נקודות." : "הדמות נוחשה נכון. הניקוד ייקבע לפי דירוג הזמנים בסוף הסיבוב.";
      controls = judging ? button("who-continue", turn.hasNext ? "לתור הבא" : "לתוצאות הסיבוב")
        : `<p class="form-hint">מחכים ל${judge} להמשך</p>`;
    } else if (state.phase === "who-verify") {
      title = "הזמן נגמר";
      if (!judging) guidance = `מחכים ל${judge} לאישור הניחוש של ${esc(turn.name)}`;
      else {
        guidance = "האם הניחוש היה נכון בזמן?";
        controls = `${button("who-solved", "כן, ניחשו נכון")}${button("who-missed", "לא ניחשו בזמן", "light")}`;
      }
    } else if (state.phase === "who-choose") {
      const chooser = state.players.find(player => player.id === turn.chooser);
      const choosing = state.me === turn.chooser;
      return withHeader(`${whoTurnHeader(state)}<h1 class="title-tag">${choosing ? "בוחרים דמות" : own ? "עוד רגע מתחילים" : title}</h1>
        <p class="who-instruction">${choosing ? `בחרו דמות שלדעתכם ${esc(turn.name)} מכיר/ה. השעון יתחיל מיד לאחר הבחירה.`
          : `${esc(chooser?.name)} בוחר/ת דמות עבור ${esc(turn.name)}. ${own ? "כשהשעון יתחיל, שאלו שאלות כן או לא בקול." : "כשתופיע הדמות, ענו רק כן או לא."}`}</p>
        ${choosing ? `<div class="who-options">${state.options.map((identity, i) => `<button type="button" class="button light" data-who-choice="${i}">${esc(identity)}</button>`).join("")}</div>` : whoCard(turn, own)}`,
        { header: "plain-head", layout: "who-screen who-turn", footer: button("leave", "יציאה מהחדר", "plain") });
    } else if (state.phase === "who-ready") {
      if (own) controls = button("who-start", "מפעילים את השעון · 60 שניות");
      else guidance = "מחכים לתחילת התור";
    } else if (own) {
      guidance = `שאלו שאלות כן או לא ונחשו בקול. האישור בידי ${judge}.`;
      controls = state.hint ? `<div class="who-hint card"><strong>הרמז שלך · נקודה פחות</strong><p>${esc(state.hint)}</p></div>`
        : button("who-hint", "רמז אישי · נקודה פחות", "light");
    } else {
      guidance = judging ? "ענו כן או לא בקול. רק אתם מאשרים את הניחוש." : `ענו רק כן או לא בקול. האישור בידי ${judge}.`;
      if (judging) controls = button("who-solved", "ניחשו נכון");
    }
    return withHeader(`${whoTurnHeader(state)}<h1 class="title-tag">${title}</h1>${state.canPass ? button("who-pass", "לא מכירים? החלפת דמות", "light") : ""}${whoCard(turn, own)}
      ${guidance ? `<p class="who-instruction">${guidance}</p>` : ""}`, {
      header: "plain-head", layout: "who-screen who-turn",
      footer: `${controls}${button("leave", "יציאה מהחדר", "plain")}`
    });
  }

  function leaveOpenPlay(state) {
    return state.format === "invite" ? "" : button("leave", "יציאה מהמשחק", "plain");
  }

  function roundHeader(state, topic, clock = true) {
    return `<div class="round-strip"><span>שאלה ${state.round} מתוך ${state.roundCount}</span>${topic ? `<span>${esc(topic)}</span>` : ""}
      ${clock && state.deadline ? '<span class="clock" data-clock dir="ltr"></span>' : ""}</div>`;
  }

  function liveStandings(state) {
    return `<div class="live-standings"><button type="button" id="game-standings-toggle" aria-expanded="false"
      aria-controls="game-standings-panel">טבלת המשחק</button>
      <div id="game-standings-panel" hidden>${standings(state)}</div></div>`;
  }

  function category(state) {
    const chooser = state.players.find(player => player.id === state.chooser);
    const choosing = state.me === state.chooser && !!state.me;
    return withHeader(`${roundHeader(state)}${liveStandings(state)}${choosing ? `<div class="topic-heading">${photo(chooser?.face || "fox", 62)}<h1>התור שלך לבחור נושא</h1></div>
      <div class="category-cards">${state.choices.map((choice, i) => `<button type="button" class="card topic"
        style="--i:${i}" data-topic="${esc(choice.key)}" aria-pressed="${draft.topic === choice.key}">${token("pick-token")}
        <span class="topic-art"><img src="/between-topic-${topicIllustrations[choice.key] || (illustratedTopics.has(choice.key) ? choice.key : "room")}.webp" alt=""></span>
        <span class="topic-label">${esc(choice.name)}</span></button>`).join("")}</div>`
      : `<h1>מחכים לבחירת נושא של ${esc(chooser?.name || "המארח")}</h1><div class="waiting-card">
        <img class="waiting-paper" src="/between-card-stack.png" alt="">
        <div class="waiting-avatar">${photo(chooser?.face || "fox", 128)}</div><strong>השאלה<br>תופיע כאן</strong></div>`}`,
    { theme: choosing ? "yellow" : "lilac", header: choosing ? "blue" : "plain-head",
      layout: choosing ? "category-screen choosing" : "category-screen waiting",
      footer: `${choosing ? `<button type="button" class="button" id="pick-topic" ${draft.topic ? "" : "disabled"}>הצגת השאלה</button>` : ""}
        ${leaveOpenPlay(state)}` });
  }

  function rangeScale(interval, limits, correct) {
    const [min, max] = limits;
    const percent = value => ((value - min) / Math.max(1, max - min) * 100).toFixed(2);
    const hitMark = correct === undefined ? "" : `<i class="answer-marker" style="--at:${percent(correct)}%"></i>`;
    return `<div class="range-scale" dir="ltr" aria-hidden="true">
      <div class="scale-track">${hitMark}<i class="scale-fill" style="--from:${percent(interval[0])}%;--to:${percent(interval[1])}%"></i>
        <i class="scale-end" style="--at:${percent(interval[0])}%"></i><i class="scale-end" style="--at:${percent(interval[1])}%"></i>
      </div><span>${min}</span><span>${max}</span></div>`;
  }

  function selectedScale(guess, tier, widths) {
    if (guess === null || tier === null || guess > 1_000_000_000) return "";
    const interval = range(guess, widths[tier]);
    const padding = Math.max(1, Math.ceil(widths[2] / 3));
    const limits = [Math.max(0, guess - widths[2] - padding), guess + widths[2] + padding];
    return `<div class="selected-scale card"><span>הטווח שלך</span><strong>${numberHTML(prettyRange(interval))}</strong>
      ${rangeScale(interval, limits)}</div>`;
  }

  function guessScreen(state) {
    const question = state.question;
    const entry = state.entry;
    const canTighten = state.phase === "tighten" && entry && entry.tier > 0 && !entry.adjusted;
    const attempt = draft.guess === "" ? null : Number(draft.guess);
    const editing = state.phase === "guess" && !entry;
    let content;
    if (editing) {
      content = `<div class="guess-control card">${inkRays()}<label for="guess-number" class="guess-label">הניחוש שלך</label>
        <button type="button" class="step" id="minus" aria-label="הפחתת אחד מהניחוש">−</button>
        <input id="guess-number" type="text" pattern="[0-9]*" inputmode="numeric" autocomplete="off" value="${esc(draft.guess)}" style="--guess-length:${draft.guess.length || 2}" placeholder="הקלידו מספר" maxlength="10" aria-describedby="guess-unit">
        <button type="button" class="step" id="plus" aria-label="הוספת אחד לניחוש">+</button>
        <small id="guess-unit">${esc(question.unit)}</small></div>
        <p class="form-hint">הקלידו מספר ובחרו טווח שיכיל את התשובה. טווח צר שווה יותר.</p>
        <div class="ranges" aria-label="בחירת רוחב הטווח">${tiers.map((tier, i) =>
          `<button type="button" class="card range-card" style="--i:${i}" data-tier="${i}" aria-pressed="${draft.tier === i}">
          ${tierArt(i)}${token("pick-token")}<strong>${tier}</strong><bdi dir="ltr" class="range-value">${rangePreview(attempt, question.widths[i])}</bdi>
          <small>${scoreByTier[i]} נק׳</small></button>`).join("")}</div>
        <div id="selected-scale">${selectedScale(attempt, draft.tier, question.widths)}</div>`;
    } else if (entry) {
      content = `<div class="locked-stack" role="status"><div class="lock-heading">${inkRays()}<strong>${canTighten ? "אפשר לצמצם את הטווח" : "הטווח ננעל"}</strong>${inkRays()}</div>
        <div class="card locked tier-${entry.tier}">${tierArt(entry.tier)}<span>ניחשתם ${numberHTML(entry.number)} · טווח ${tiers[entry.tier]}</span>
          <strong>${numberHTML(prettyRange(range(entry.number, question.widths[entry.tier])))}</strong></div></div>`;
    } else {
      content = '<p class="status-line">הזמן לניחוש הסתיים</p>';
    }
    if (state.phase === "tighten") content = `<p class="hint card"><strong>רמז</strong> ${esc(state.hint)}</p>${content}`;
    if (!editing) content += `${roster(state, true)}<p class="status-line">${canTighten ? "אפשר לצמצם את הטווח בדרגה אחת" : "מחכים לכולם"}</p>`;
    return withHeader(`${roundHeader(state, question.topic)}${liveStandings(state)}<h1 class="question">${esc(question.prompt)}</h1>${content}`, {
      header: "blue", layout: "guess-screen",
      footer: `${editing ? `<button type="button" id="lock" class="button" ${attempt === null || draft.tier === null ? "disabled" : ""}>נעילת הניחוש</button>`
        : canTighten ? `${button("tighten", `מצמצמים ל־${numberHTML(prettyRange(range(entry.number, question.widths[entry.tier - 1])))}`)}${button("keep", "נשארים עם הטווח", "light")}` : ""}${leaveOpenPlay(state)}`
    });
  }

  function answerCard(state, onStage = false) {
    return `<div class="answer-wrap" style="--digits:${String(state.answer).length}">${onStage ? '<img class="reveal-rays" src="/between-rays.png" alt="">' : inkRays()}
      ${token("drop-token")}<div class="answer card">
      <strong>${numberHTML(state.answer)}</strong><span>${esc(state.question.unit)}</span>
    </div></div>`;
  }

  function roundWinner(state) {
    const leaders = state.players.filter(player => state.roundWinners?.includes(player.id));
    if (state.format === "solo") return `<p class="status-line">נקודות בסיבוב · ${numberHTML(state.results[0]?.total ?? 0)}</p>`;
    if (!leaders.length) return '<p class="round-winner nobody">אף אחד לא פגע בסיבוב</p>';
    const label = leaders.length === 1 ? "ניצחון בסיבוב" : "ניצחון משותף בסיבוב";
    return `<div class="round-winner">${confetti()}<div class="winner-faces">${leaders.slice(0, 3).map(celebratingFace).join("")}</div>
      <div><small>${label}</small><strong>${esc(leaders.map(player => player.name).join(" · "))}</strong></div></div>`;
  }

  function resultRows(state, big = false) {
    const rows = big ? state.results : [...state.results].sort((a, b) => b.total - a.total);
    return `<div class="result-grid ${big ? "stage-results" : "round-results card"}" data-count="${state.players.length}">${rows.flatMap((row, i) => {
      const player = state.players.find(candidate => candidate.id === row.id);
      if (!player) return [];
      const wins = state.roundWinners?.includes(player.id);
      const tally = [`${score(row.points)} על הטווח`, row.exactBonus && `${score(1)} ניחוש מדויק`, row.bonus && `${score(1)} בחירת נושא`].filter(Boolean).join(" · ");
      const shownRange = `<span class="result-range">${numberHTML(prettyRange(row.range))}</span>`;
      const pick = row.number == null ? '<small class="result-guess">לא ננעל ניחוש</small>' : `<small class="result-guess">ניחוש ${numberHTML(row.number)} · ${tiers[row.tier]}</small>`;
      return [`<div class="${big ? "card " : ""}result ${row.points ? "hit" : "miss"} ${wins ? "leader" : ""} points-${row.points}" style="--i:${i}">
        <div class="result-avatar">${wins && big ? celebratingFace(player) : photo(player.face, big ? 118 : 54)}</div>
        <div class="result-copy"><strong>${esc(player.name)}${player.id === state.me ? " · אתם" : ""}</strong>
          ${big ? "" : `<span class="hit-label">${row.exactBonus ? "בול" : row.points ? "פגיעה" : row.range ? "פספוס" : "לא ננעל"}</span>`}
          <div class="result-pick">${shownRange}${pick}</div>
          <span class="earned">${score(row.total)}</span>
          <small class="bonus-note">${tally}</small>
        </div>
      </div>`];
    }).join("")}</div>`;
  }

  function reveal(state) {
    const mine = state.results.find(row => row.id === state.me);
    const summary = mine?.range ? `ניחשתם ${numberHTML(mine.number)} · הטווח שלכם ${numberHTML(prettyRange(mine.range))} · ${score(mine.total)} נק׳` : "הזמן הסתיים בלי ניחוש נעול";
    return withHeader(`${roundHeader(state, null, false)}<h1 class="question">${esc(state.question.prompt)}</h1><p class="status-line">התשובה הנכונה</p>${answerCard(state)}
      <div class="game-callout" data-tone="${mine?.points ? "good" : "neutral"}">${summary}
      <p>המשך אוטומטי בעוד <b data-clock></b> שניות</p></div>${roundWinner(state)}
      ${state.note ? `<p class="fact">${esc(state.note)}</p>` : ""}${resultRows(state)}
      <details class="scoring-help"><summary>איך נקבע המנצח?</summary>
        <p>טווח שכולל את התשובה שווה 3 נק׳ בצר, 2 בבינוני ו־1 ברחב. ניחוש בול מוסיף נקודה.</p>
        <p>מי שבחר את הנושא מקבל נקודה אם היה בין המובילים לפני הבונוס. הניקוד הגבוה מנצח. בשוויון חיובי יש ניצחון משותף, גם אם אחד היה קרוב יותר.</p>
      </details>
      <section class="score-section"><h2>טבלה מצטברת</h2>${standings(state)}</section>`,
    { theme: "yellow", header: "plain-head", layout: "reveal-screen",
      footer: `${state.me === state.host ? button("next", state.round === state.roundCount ? "לסיכום המשחק" : "לסיבוב הבא") : ""}
        ${leaveOpenPlay(state)}` });
  }

  function standings(state) {
    const sorted = [...state.players].sort((a, b) => b.score - a.score);
    return `<ol class="standings card">${sorted.map(player => `<li><span class="place">${sorted.findIndex(item => item.score === player.score) + 1}</span>
      ${photo(player.face, 38)}<strong>${esc(player.name)}</strong><b class="earned">${numberHTML(player.score)} נק׳</b></li>`).join("")}</ol>`;
  }

  function endTitle(state) {
    if (state.format === "solo") return `הניקוד שלכם · ${numberHTML(state.players[0].score)}`;
    if (state.format === "quick" && state.winners.length !== 1) return "תיקו!";
    const names = state.players.filter(player => state.winners.includes(player.id)).map(player => player.name);
    if (!names.length) return state.format === "quick" ? "היריב ניצח" : "סיימנו את המשחק";
    return names.length === 1 ? `הניצחון של ${esc(names[0])}!` : `ניצחון משותף · ${esc(names.join(" + "))}`;
  }

  function podium(state) {
    const winners = state.format === "solo" ? [] : state.players.filter(player => state.winners.includes(player.id));
    const single = winners.length === 1;
    const reason = rivalExit(state.reason);
    return withHeader(`<div class="podium-title">${inkRays()}<h1 class="title-tag">${endTitle(state)}</h1>${inkRays()}</div>
      ${reason ? `<p class="status-line">${reason}</p>` : ""}
      ${winners.length ? `<div class="winner-card ${single ? "single" : "shared card"}">
        ${winners.slice(0, 5).map(celebratingFace).join("")}${token("drop-token")}${confetti()}
        <strong>${single ? esc(winners[0].name) : `${winners[0].score} נק׳`}</strong></div>` : ""}
      ${matchReward(state)}<section class="score-section"><h2>טבלת סיום</h2>${standings(state)}</section>`,
      { theme: "lilac", header: "plain-head", layout: "podium-screen", footer: `${state.format === "quick" ? button("search-again", "חיפוש יריב חדש")
        : state.me === state.host ? button("again", "משחק נוסף") : ""}
        ${button("leave", "יציאה מהחדר", "plain")}` });
  }

  function rules() {
    return withHeader(`<h1>איך משחקים?</h1><ol class="rule-list">
      <li>בכל סיבוב שחקן אחר בוחר נושא מתוך שלושה קלפים.</li>
      <li>מקלידים ניחוש ובוחרים כמה מרווח להשאיר סביבו. שני הקצוות כלולים בטווח.</li>
      <li>כשפוגעים, טווח צר שווה 3 נקודות, בינוני 2 ורחב 1. פספוס שווה אפס.</li>
      <li>ניחוש בול במספר הנכון מזכה בעוד נקודה.</li>
      <li>מי שבחר נושא מקבל עוד נקודה אם קיבל את הניקוד הגבוה בסיבוב לפני בונוס הנושא, גם בשוויון.</li>
      <li>אחרי עשר שאלות, הניקוד המצטבר הגבוה ביותר מנצח.</li></ol>`, { back: true });
  }

  function matchReward(state) {
    if (!session.profile || state.format === "solo") return "";
    if (state.reward) return `<div class="card match-reward"><b>${numberHTML(`+${state.reward.xp} XP`)}</b>
      <button type="button" class="text" id="profile">להתקדמות שלי</button></div>`;
    return state.reason ? '<p class="form-hint">המשחק הסתיים מוקדם ולא נכלל בדירוג.</p>' : "";
  }

  function loadingData(message) {
    return error ? button("data-retry", "ניסיון נוסף", "light") : `<p role="status">${message}</p>`;
  }

  function challengeList(challenges) {
    const titles = {
      "daily-play": "להשלים 3 משחקים",
      "daily-win": "לנצח במשחק אחד",
      "weekly-variety": "לשחק בשני משחקים שונים"
    };
    return `<ul class="challenge-list">${challenges.map(challenge => {
      const done = challenge.progress === challenge.goal;
      return `<li class="card challenge" data-complete="${done}">
        <div><small>${challenge.period === "day" ? "היום" : "השבוע"}</small>
          <strong>${titles[challenge.id]}</strong></div>
        <div class="challenge-reward"><b>${numberHTML(`+${challenge.xp} XP`)}</b>
          <span>${done ? "✓ הושלם" : numberHTML(`${challenge.progress} / ${challenge.goal}`)}</span></div>
        <progress aria-label="${titles[challenge.id]}" value="${challenge.progress}" max="${challenge.goal}"></progress>
      </li>`;
    }).join("")}</ul>`;
  }

  function profile() {
    if (!data) return withHeader(`<h1>הפרופיל שלי</h1>${loadingData("טוענים את הפרופיל…")}`, { back: true });
    const { profile: user, stats } = data;
    const { xp, level, progress, goal } = stats.progression;
    const winRate = stats.played ? Math.round(stats.wins / stats.played * 100) : 0;
    return withHeader(`<h1>הפרופיל שלי</h1>
      <section class="profile-level card" aria-label="דרגה והתקדמות">
        <div class="profile-name">${photo(user.face, 65)}<div><strong><bdi>${esc(user.name)}</bdi></strong>
          <button type="button" id="edit-profile" class="text">עריכת פרופיל</button></div></div>
        <div class="level-meta"><b>דרגה ${numberHTML(level)}</b><span>${numberHTML(`${xp} XP`)} בסך הכול</span></div>
        <progress aria-label="התקדמות לדרגה הבאה" value="${progress}" max="${goal}"></progress>
        <small>עוד ${numberHTML(`${goal - progress} XP`)} לדרגה ${numberHTML(level + 1)}</small>
      </section>
      <dl class="stats card"><div><dt>משחקים</dt><dd>${stats.played}</dd></div><div><dt>ניצחונות</dt><dd>${stats.wins}</dd></div>
      <div><dt>אחוז ניצחון</dt><dd>${numberHTML(`${winRate}%`)}</dd></div></dl>
      <section class="profile-section"><h2>אתגרים</h2>${challengeList(stats.challenges)}</section>
      <section class="profile-section"><h2>סטטיסטיקה לפי משחק</h2><ul class="game-stats card">${gameCovers.map(({ mode }) => {
        const counts = stats.byGame[mode] || { played: 0, wins: 0 };
        return `<li><strong>${gameNames[mode]}</strong><span>${counts.wins} ניצ׳ מתוך ${matchCount(counts.played)}</span></li>`;
      }).join("")}</ul></section>
      <section class="profile-section"><h2>משחקים אחרונים</h2>${stats.recent.length ? `<ul class="history card">${stats.recent.map(row =>
        `<li><span><strong>${gameNames[row.mode]}</strong><small>${numberHTML(row.day)}</small></span>
          <b>${row.won ? "ניצחון · " : ""}${numberHTML(row.score)} נק׳</b></li>`).join("")}</ul>`
        : '<p class="empty">ההיסטוריה מתעדכנת כשמסיימים משחק מול אנשים.</p>'}</section>`,
      { back: true, layout: "profile-screen", footer: button("logout", "התנתקות", "plain") });
  }

  function editProfile() {
    return withHeader(`<h1>עריכת פרופיל</h1><form id="profile-form">
      <label for="nickname">כינוי</label><input id="nickname" maxlength="18" value="${esc(draft.name)}" required>
      <p class="field-label" id="face-picker-label">דמות</p>${facePicker(draft.face)}
      <button class="button" type="submit">שמירה</button></form>`, { back: true });
  }

  function leaders() {
    let rank = 0;
    return withHeader(`<h1>טבלת המובילים</h1><div class="leader-filter">
      <label for="leader-mode">משחק</label><select id="leader-mode">${["all", ...Object.keys(gameNames)].map(mode =>
        `<option value="${mode}" ${leaderMode === mode ? "selected" : ""}>${gameNames[mode] || "כל המשחקים"}</option>`).join("")}</select>
      </div><div class="tabs card" role="group" aria-label="תקופת דירוג">
      <button type="button" data-period="day" aria-pressed="${period === "day"}">היום</button>
      <button type="button" data-period="week" aria-pressed="${period === "week"}">השבוע</button></div>
      ${data ? data.leaders.length ? `<ol class="standings card leader-rows">${data.leaders.map((row, i) => {
        if (row.wins !== data.leaders[i - 1]?.wins) rank = i + 1;
        return `<li><b class="rank">${rank}</b>${photo(row.face, 38)}
          <div class="leader-player"><strong><bdi>${esc(row.name)}</bdi></strong><small>${matchCount(row.played)}</small></div>
          <span class="earned">${row.wins} ניצ׳</span></li>`;
      }).join("")}</ol>` : '<p class="empty">הניצחונות הראשונים יופיעו כאן.</p>' : loadingData("טוענים את הטבלה…")}`,
      { back: true, theme: "yellow", layout: "leaders-screen" });
  }

  function stage(state) {
    let content;
    const title = gameNames[state?.mode] || gameNames.between;
    if (!state || state.phase === "lobby") {
      content = `<div class="stage-lobby"><h1>${title}</h1>${state ? `${joinTicket(state)}${roster(state)}`
        : `<form id="tv-form">${codeInput()}<button class="button" type="submit">צפייה במשחק</button></form>`}</div>`;
    } else if (state.mode === "who") {
      if (state.phase === "who-reveal") {
        content = `<p class="pill">סיבוב ${numberHTML(state.round)}</p>${whoWinner(state)}${whoPlacements(state)}${standings(state)}`;
      } else {
        const { turn } = state;
        const status = {
          "who-ready": "מחכים לתחילת התור",
          "who-choose": "בוחרים דמות מוכרת לתור הבא",
          "who-active": "שואלים שאלות כן או לא",
          "who-verify": "הזמן נגמר · מחכים לאישור השחקנים"
        }[state.phase] ?? whoTurnResult(turn);
        content = `${whoTurnHeader(state)}<div class="stage-question">${photo(turn.face, 120)}
          <h1>התור של ${esc(turn.name)}</h1><p>${status}</p></div>`;
      }
    } else if (state.phase === "reveal") {
      content = `${roundHeader(state, null, false)}<h1>${esc(state.question.prompt)}</h1><p>התשובה הנכונה</p>${answerCard(state, true)}${resultRows(state, true)}`;
    } else if (state.phase === "over") {
      content = `<h1 class="stage-title">${endTitle(state)}</h1>${standings(state)}`;
    } else if (state.phase === "topic") {
      const chooser = state.players.find(player => player.id === state.chooser);
      content = `${roundHeader(state)}<div class="stage-question"><h1>בחירת נושא · ${esc(chooser?.name)}</h1>
        <div class="stage-topics">${state.choices.map(choice => `<span class="card">${esc(choice.name)}</span>`).join("")}</div></div>${roster(state)}`;
    } else {
      content = `${roundHeader(state, state.question.topic)}<div class="stage-question"><h1>${esc(state.question.prompt)}</h1>
        ${state.hint ? `<p class="hint card">${esc(state.hint)}</p>` : ""}</div>${roster(state, true)}`;
    }
    return `<section class="stage phase-${state?.phase || "lobby"}"><header>${mark()}<span>${title}</span></header>
      ${content}${notice()}</section>`;
  }

  function gameCoverArt(mode) {
    const cover = gameCovers.find(item => item.mode === mode);
    if (cover.art) return `<img src="${cover.art}" alt="">`;
    const pieces = {
      grid: '<span class="cover-piece cover-grid-art"><i>×</i><i></i><i>○</i><i></i><i>×</i><i></i><i>○</i><i></i><i>×</i></span>',
      confidence: '<span class="cover-piece cover-check-art"><i><b>✓</b></i><i><b>✓</b></i><i><b>×</b></i></span>',
      timeline: '<span class="cover-piece cover-timeline-art"><b>1903</b><b>1969</b><b>2001</b></span>',
      auction: '<span class="cover-auction-art"><b>3</b><b>5</b><b>7</b></span>'
    };
    return `<span class="duel-cover-art" aria-hidden="true" dir="ltr">
      ${cover.faces.map(face => `<span class="duel-cover-face">${photo(face, 72)}</span>`).join("")}
      ${pieces[mode]}
    </span>`;
  }

  function duelHome(mode) {
    return withHeader(`<h1>${gameNames[mode]}</h1>
      <div class="duel-hero card" data-game="${mode}">${gameCoverArt(mode)}</div>
      <p>${duelDescriptions[mode]}</p>
      ${mode === "auction" ? "" : button("duel-quick", "חיפוש יריב") + button("duel-solo", "משחק לבד", "light")}
      ${button("create", mode === "auction" ? "פתיחת חדר" : "פתיחת חדר לחבר", mode === "auction" ? "" : "light")}${button("join", "הצטרפות בקוד", "plain")}
      ${onlineNav()}<a href="/games">כל המשחקים</a>`, { header: "plain-head", layout: "duel-screen" });
  }

  function duelTrack(state, current = state.actor) {
    const showMarks = state.mode === "grid" && state.order;
    return `<ul class="duel-track" data-group="${state.players.length > 2}">${state.players.map(player => `<li class="card" data-current="${player.id === current}">
      ${photo(player.face, 32)}<strong>${esc(player.name)}${player.id === state.me ? " · אתם" : ""}</strong>
      ${showMarks ? `<span class="duel-symbol">${state.teams[0].includes(player.id) ? "×" : "○"}</span>`
        : `<b>${numberHTML(player.score)} נק׳</b>`}
    </li>`).join("")}</ul>`;
  }

  function duelBoard(state) {
    const enabled = state.phase === "grid-pick" && state.actor === state.me;
    return `<div class="duel-board" role="group" aria-label="לוח שלוש בשורה">
      ${state.board.map((cell, index) => {
        const mark = cell.owner ? cell.owner === state.order[0] ? "×" : "○" : "";
        return `<button type="button" class="card" data-cell="${index}" data-mark="${mark}"
          data-winning="${state.line?.includes(index) || false}" data-active="${state.cell === index}"
          aria-label="${esc(cell.topic)}${mark ? ` · ${mark}` : ""}" ${!enabled || mark ? "disabled" : ""}>
          ${mark ? `<span class="duel-symbol">${mark}</span>` : ""}<small>${esc(cell.topic)}</small></button>`;
      }).join("")}</div>`;
  }

  function gridPlay(state) {
    const actor = state.players.find(player => player.id === state.actor);
    const own = state.actor === state.me;
    const reveal = state.phase === "grid-reveal";
    const question = state.question;
    const label = reveal ? `${own ? "אתם" : esc(actor?.name)} · ${state.results.correct ? `תשובה נכונה, המשבצת נתפסה (${score(1)} נק׳)`
      : state.results.pick === null ? "הזמן נגמר (0 נק׳)" : "תשובה שגויה, המשבצת פנויה (0 נק׳)"}`
      : own ? state.phase === "grid-pick" ? "התור שלכם · בחרו משבצת" : "התור שלכם · לחיצה שולחת מיד"
        : `התור של ${esc(actor?.name)} · ${question ? "ממתינים לתשובה" : "ממתינים לבחירת משבצת"}`;
    const choices = question ? `<section class="duel-question card"><p class="duel-category">${esc(state.board[state.cell].topic)}</p>
      <h2 tabindex="-1" data-game-focus>${esc(question.prompt)}</h2><div class="duel-answers">${question.options.map((option, index) => `<button type="button" class="button light"
        data-grid-answer="${index}" data-answer="${!reveal ? "" : question.answers.includes(index) ? "right" : state.results.pick === index ? "wrong" : ""}"
        data-viewing="${!own && !reveal}"
        ${!own || reveal ? "disabled" : ""}><span>${esc(option)}${reveal && (question.answers.includes(index) || state.results.pick === index) ? `<small>${[question.answers.includes(index) ? "התשובה הנכונה" : "", state.results.pick === index ? own ? "הבחירה שלכם" : `הבחירה של ${esc(actor?.name)}` : ""].filter(Boolean).join(" · ")}</small>` : ""}</span></button>`).join("")}</div></section>` : "";
    const tone = reveal ? state.results.correct ? "good" : "neutral" : own ? "active" : "neutral";
    return `<p class="duel-status game-callout" data-tone="${tone}" role="status">${label}</p>${choices}${duelBoard(state)}`;
  }

  function confidenceLockLabel() {
    return picks.size ? `אישור הבחירה (${numberHTML(picks.size)})` : "בחרו תשובות לאישור";
  }

  function confidencePlay(state) {
    const reveal = state.phase === "confidence-reveal";
    const locked = Array.isArray(state.entry);
    const own = state.results?.find(row => row.id === state.me);
    const rivals = state.results?.filter(row => row.id !== state.me) || [];
    const selected = own?.picks || state.entry || [...picks];
    const who = state.mode === "who";
    const waitingFor = state.players.length > 2 ? "שאר השחקנים" : "היריב";
    const hint = reveal ? who ? "הזהות נחשפה" : "התוצאה שלכם בשאלה"
      : locked ? `${who ? "התשובה נעולה" : "התשובות נעולות"} · מחכים ל${waitingFor}`
        : who ? `לחיצה שולחת מיד · זיהוי עכשיו שווה ${numberHTML(state.question.points)} נק׳`
          : `סמנו ואשרו · פגיעה ${score(1)} · טעות ${score(-1)} · ללא סימון 0`;
    const clues = who ? `<ol class="duel-clues" aria-label="רמזים">${state.question.clues.map(clue => `<li>${esc(clue)}</li>`).join("")}</ol>` : "";
    const others = rivals.length ? `<details class="other-picks"><summary>מה בחרו האחרים?</summary>
      ${rivals.map(row => `<p><strong>${esc(state.players.find(p => p.id === row.id)?.name || "שחקן שיצא")}</strong> · ${row.picks.length
        ? row.picks.map(index => esc(state.question.options[index])).join(" · ") : roundDetail(state, row)}</p>`).join("")}</details>` : "";
    const choices = state.question.options.map((option, index) => {
      const chosen = selected.includes(index);
      const right = reveal && state.question.answers.includes(index);
      const result = !reveal ? "" : right ? chosen || who ? "right" : "missed" : chosen ? "wrong" : "";
      const label = !reveal ? "" : chosen
        ? (right ? "בחרתם נכון" : "בחרתם תשובה שגויה") + (who ? "" : ` · ${score(right ? 1 : -1)}`)
        : right ? who ? "התשובה הנכונה" : "נכונה · לא סימנתם · 0" : "";
      return `<button type="button" class="button light" data-confidence-pick="${index}" aria-pressed="${chosen}"
        data-answer="${result}" data-multiple="${!who && !reveal}"
        ${reveal || locked ? "disabled" : ""}>
        <span>${esc(option)}${label ? `<small>${label}</small>` : ""}</span></button>`;
    }).join("");
    const answerSummary = reveal && own ? `<div class="game-callout" data-tone="${own.points > 0 ? "good" : "neutral"}">
        <strong>הניקוד שלכם · ${score(own.points)} נק׳</strong>
        <p>${roundDetail(state, own)}</p>
        ${own.picks.length ? `<p>בחרתם · ${esc(own.picks.map(index => state.question.options[index]).join(" · "))}</p>` : ""}
        <p>${who ? "הדמות הנכונה" : "התשובות הנכונות"} · ${esc(state.question.answers.map(index => state.question.options[index]).join(" · "))}</p>
      </div>` : "";
    const compact = !who && state.question.options.length >= 5 && state.question.options.every(option => option.length <= 20);
    return `<section class="duel-question card"><h2 tabindex="-1" data-game-focus>${esc(state.question.prompt)}</h2>
      <p class="duel-status" role="status">${hint}</p>${answerSummary}${clues}<div class="duel-answers" data-compact="${compact}">${choices}</div></section>
      ${!who && !locked && !reveal ? button("confidence-lock", confidenceLockLabel()) + button("confidence-skip", "דילוג על השאלה", "plain") : ""}
      ${reveal ? others + triviaRoundScores(state, "בשאלה") : ""}
      ${reveal && state.format === "solo" ? button("duel-next", state.round === state.roundCount ? "לתוצאות המשחק" : "לשאלה הבאה") : ""}`;
  }

  // Says in words why a row got its points, so the number is never a mystery.
  function roundDetail(state, row) {
    if (row.timedOut) return "הזמן נגמר לפני האישור";
    if (state.mode === "timeline") {
      const n = state.question.events.length;
      return row.picks.length ? `${numberHTML(row.points)} מתוך ${numberHTML(n * (n - 1) / 2)} זוגות בסדר נכון` : "לא סידרו";
    }
    if (state.mode === "who") return row.points > 0 ? `זיהוי נכון עם ${numberHTML(4 - row.points)} רמזים` : row.picks.length ? "טעות" : "לא ענו";
    if (!row.picks.length) return "דילגו";
    const hits = row.picks.filter(index => state.question.answers.includes(index)).length;
    const parts = [hits && `${numberHTML(hits)} ${hits === 1 ? "נכונה" : "נכונות"} (${score(hits)})`,
      row.picks.length > hits && `${numberHTML(row.picks.length - hits)} ${row.picks.length - hits === 1 ? "שגויה" : "שגויות"} (${score(hits - row.picks.length)})`];
    return parts.filter(Boolean).join(" · ");
  }

  function triviaRoundScores(state, label) {
    const players = new Map(state.players.map(player => [player.id, player]));
    const rows = state.results.map(row => ({
      name: players.get(row.id)?.name || "שחקן שיצא",
      face: players.get(row.id)?.face || "fox",
      total: players.get(row.id)?.score ?? row.points, ...row
    })).sort((a, b) => b.points - a.points || b.total - a.total);
    return `<table class="card trivia-scores" aria-label="ניקוד">
      <thead><tr><th scope="col">שחקן</th><th scope="col">${label}</th><th scope="col">מצטבר</th></tr></thead>
      <tbody>${rows.map(player => `<tr data-round-winner="${state.roundWinners?.includes(player.id) ?? false}">
        <th scope="row"><span class="trivia-score-player">${photo(player.face, 28)}<span>${esc(player.name)}${player.id === state.me ? " · אתם" : ""}</span></span>
          <small class="trivia-why">${roundDetail(state, player)}</small></th>
        <td>${score(player.points)} נק׳</td>
        <td>${numberHTML(player.total)} נק׳</td>
      </tr>`).join("")}</tbody></table>`;
  }

  function timelineRoom(state) {
    const settings = { header: "plain-head", layout: "duel-screen timeline-screen", footer: button("leave", "יציאה מהמשחק", "plain") };
    if (state.phase === "duel-over") {
      const winners = state.players.filter(player => state.winners?.includes(player.id)).map(player => player.name);
      const summary = state.format === "solo" ? `${numberHTML(state.players[0].score)} נק׳ בסך הכול`
        : winners.length === 1 ? `הניצחון של ${esc(winners[0])}!`
          : winners.length ? `ניצחון משותף · ${esc(winners.join(" ו־"))}` : "תיקו במקום הראשון";
      const reason = rivalExit(state.reason);
      const canReplay = state.format === "solo" || state.format === "invite" &&
        state.host === state.me && state.players.length >= 2;
      const again = canReplay ? button("again", "משחק נוסף")
        : state.format === "quick" ? button("search-again", "חיפוש יריב חדש") : "";
      return withHeader(`<div class="timeline-heading"><p>מכונת הזמן</p><h1>תוצאות המשחק</h1></div>
        <p class="timeline-outcome">${summary}</p>${reason ? `<p>${reason}</p>` : ""}${standings(state)}${matchReward(state)}${again}`, settings);
    }

    const clock = state.deadline ? '<span class="pill timeline-clock" data-clock aria-label="שניות שנותרו"></span>' : "";
    if (state.phase === "duel-countdown") {
      return withHeader(`<h1>מכונת הזמן</h1><p class="duel-timing">מתחילים בעוד ${clock}</p>`, settings);
    }

    const { events, topic } = state.question;
    const revealed = state.phase === "confidence-reveal";
    const locked = Array.isArray(state.entry);
    const editing = !revealed && !locked;
    const order = revealed ? [...events].sort((a, b) => a.year - b.year).map(event => event.index)
      : state.entry || (timelineOrder.length ? timelineOrder : events.map(event => event.index));
    const own = revealed ? state.results.find(row => row.id === state.me) : null;
    const wrongPairs = [];
    if (own?.picks.length) {
      for (let i = 0; i < own.picks.length; i++) {
        for (const later of own.picks.slice(i + 1)) {
          const earlier = own.picks[i];
          if (events[earlier].year > events[later].year) wrongPairs.push([events[later], events[earlier]]);
        }
      }
    }
    const labels = order.map((index, place) => {
      const event = events[index];
      const mine = own?.picks.indexOf(index) ?? -1;
      const tag = !revealed ? "" : mine < 0 ? '<small class="timeline-mine">לא סידרתם</small>'
        : `<small class="timeline-mine" data-match="${mine === place}">${mine === place ? "✓ במקום הנכון" : `סידרתם: מקום ${numberHTML(mine + 1)}`}</small>`;
      return `<li class="timeline-event" data-timeline-index="${index}">${editing
        ? `<button class="card timeline-card" type="button" aria-describedby="timeline-keys" aria-pressed="${timelineSelection === index}">${esc(event.title)}</button>`
        : `<div class="card timeline-card">${revealed ? `<b class="timeline-year">${numberHTML(event.year)}</b>` : ""}<span>${esc(event.title)}</span>${tag}</div>`}
      </li>`;
    }).join("");
    const round = `סיבוב ${numberHTML(state.round)} מתוך ${numberHTML(state.roundCount)}`;
    const status = revealed ? "הניקוד נקבע לפי זוגות בסדר הנכון, גם אם המיקום המדויק שונה." : locked ? "הסדר ננעל. מחכים לשאר המשתתפים." : "גררו כרטיס או הקישו עליו ואז על היעד. כל זוג בסדר הנכון שווה נקודה. אשרו לפני תום הזמן.";
    const next = state.canContinue ? button("duel-next", state.round === state.roundCount ? "לתוצאות המשחק" : "לסיבוב הבא")
      : `<p class="timeline-wait">מחכים ל${esc(state.players.find(p => p.id === state.host)?.name)} להמשך</p>`;
    const winners = revealed ? state.results.filter(row => state.roundWinners.includes(row.id))
      .map(row => row.name || state.players.find(player => player.id === row.id)?.name || "שחקן שיצא") : [];
    const outcome = state.format === "solo" ? "" : winners.length === 1 ? `ניצחון בסיבוב · ${esc(winners[0])}`
      : winners.length > 1 ? `ניצחון משותף בסיבוב · ${esc(winners.join(" ו־"))}` : "הסיבוב הסתיים בלי נקודות";
    return withHeader(`<div class="timeline-meta"><span>${round} · ${esc(topic)}</span>${clock}</div>
      <div class="timeline-heading"><h1>${revealed ? "הסדר הנכון" : "מה קרה קודם?"}</h1>
        ${status ? `<p role="status">${status}</p>` : ""}</div>
      ${revealed && outcome ? `<p class="timeline-outcome" role="status">${outcome}</p>` : ""}
      ${revealed && own ? `<p class="timeline-outcome">${own.timedOut ? "הזמן נגמר לפני האישור · 0 נק׳" : `${numberHTML(own.points)} מתוך 6 זוגות בסדר הנכון`}</p>` : ""}
      <div class="timeline-sequence">
        ${editing ? `<span id="timeline-keys" class="timeline-visually-hidden">אפשר לבחור כרטיס וללחוץ על הכרטיס במיקום הרצוי, או להזיז עם מקשי החצים למעלה ולמטה.</span>
          <span class="timeline-visually-hidden" id="timeline-announcement" role="status"></span>` : ""}
        <span class="timeline-endpoint"><b>1</b> למעלה · מה קרה ראשון?</span>
        <ol class="timeline-events" role="list">${labels}</ol>
        <span class="timeline-endpoint"><b>4</b> למטה · מה קרה אחרון?</span>
      </div>
      ${editing ? button("timeline-lock", "אישור הסדר") : ""}
      ${revealed ? `<section class="card timeline-comparison"><h2>הסדר שבחרתם</h2>${own?.picks.length ? `<ol>${own.picks.map((index, i) => `<li>${esc(events[index].title)} · ${numberHTML(events[index].year)} <small>${order[i] === index ? "✓ מקום נכון" : `מקום נכון: ${numberHTML(order.indexOf(index) + 1)}`}</small></li>`).join("")}</ol>` : "<p>לא הוגש סדר בזמן</p>"}${wrongPairs.length ? `<h3>זוגות שהפכתם</h3><ul>${wrongPairs.map(([earlier, later]) => `<li>${numberHTML(earlier.year)} · ${esc(earlier.title)}<br>לפני ${numberHTML(later.year)} · ${esc(later.title)}</li>`).join("")}</ul>` : ""}</section>${triviaRoundScores(state, "בסיבוב")}<div class="timeline-next">${next}</div>` : ""}`, settings);
  }

  function auctionRoom(state) {
    const settings = { header: "plain-head", layout: "duel-screen auction-screen", footer: button("leave", "יציאה מהמשחק", "plain") };
    const name = id => esc(state.players.find(player => player.id === id)?.name || "שחקן שיצא");
    const host = state.me === state.host;
    if (state.phase === "auction-over") {
      const winners = state.winners.map(name);
      const outcome = winners.length > 1 ? `ניצחון משותף · ${winners.join(" ו־")}`
        : winners.length ? `הניצחון של ${winners[0]}!` : "המשחק הסתיים בלי נקודות";
      return withHeader(`<div class="auction-heading"><p>מכרז ידע</p><h1>תוצאות המשחק</h1></div>
        <p class="game-callout" data-tone="good">${outcome}</p>${standings(state)}
        ${host && state.players.length >= 2 ? button("again", "משחק נוסף") : ""}`, settings);
    }

    const speaking = state.me === state.speaker;
    const turn = state.me === state.actor;
    const bidding = state.phase === "auction-bidding";
    const result = state.phase === "auction-result";
    const round = `סיבוב ${numberHTML(state.round)} מתוך ${numberHTML(state.roundCount)}`;
    const clockLabel = bidding ? "להצעה" : state.phase === "auction-ready" ? "להתחלה" : "למענה";
    const clock = state.deadline ? `<span class="auction-clock">${clockLabel}
      <span class="pill" data-clock aria-label="שניות ${clockLabel}"></span></span>` : "";
    let status = "";
    let detail = "";
    let controls = "";
    if (bidding) {
      const full = state.bid?.amount === state.theme.limit;
      status = turn ? !state.bid ? "התור שלכם לפתוח את המכרז" : full ? "הגענו להצעה המרבית" : "התור שלכם להעלות או לאתגר"
        : `התור של ${name(state.actor)}`;
      detail = !state.bid ? "יש 20 שניות לענות בקול. בלי הצעה עוברים לנושא הבא."
        : `${full ? "נשאר רק לאתגר. " : ""}בתום הזמן יתחיל אתגר אוטומטי מול ${name(state.bid.player)}.`;
      const min = (state.bid?.amount ?? 1) + 1;
      const amounts = Array.from({ length: Math.max(0, state.theme.limit - min + 1) }, (_, i) => min + i);
      if (turn && amounts.length) {
        const label = state.bid ? "לכמה תשובות תוכלו להעלות?" : "כמה תשובות תוכלו לתת?";
        controls = `<div class="auction-offer"><p id="auction-offer-label">${label}</p>
          <div class="auction-bids" role="group" aria-labelledby="auction-offer-label">${amounts.map(amount =>
            `<button type="button" class="button light" data-auction-bid="${amount}" aria-label="הצעה של ${amount} תשובות">${amount}</button>`).join("")}
          </div></div>`;
      }
      if (turn && state.bid) controls += button("auction-challenge", `אתגרו את ${name(state.bid.player)}`);
      if (host && !state.bid) controls += button("auction-skip", "דילוג על הנושא", "plain");
    } else if (state.phase === "auction-ready") {
      status = speaking ? "התכוננו לענות בקול" : `${name(state.speaker)} בהכנות למענה`;
      detail = `${state.automatic ? "הזמן נגמר · אתגר אוטומטי" : "אתגר"} מול ${name(state.challenger)}. בתום ההכנה יתחילו 20 שניות למענה. השיפוט בידי ${name(state.referee)}.`;
      if (speaking) controls = button("auction-speak", "להתחיל עכשיו · 20 שניות");
    } else if (state.phase === "auction-speaking") {
      status = speaking ? "עכשיו עונים בקול" : `${name(state.speaker)} עונה בקול`;
      detail = `כל תשובה צריכה להיות נכונה ושונה. השיפוט בידי ${name(state.referee)}.`;
      if (speaking) controls = button("auction-finished", "סיימתי לענות", "light");
    } else if (state.phase === "auction-judge") {
      status = state.canJudge ? "האם כל התשובות ניתנו בזמן?" : `ממתינים להכרעה של ${name(state.referee)}`;
      if (state.canSkipStalled) {
        detail = "אין חיבור לשופט. אפשר להמתין או לדלג בלי ניקוד.";
        controls = button("auction-skip", "דילוג ללא ניקוד", "light");
      } else if (state.canJudge) {
        detail = `צריך לשמוע ${numberHTML(state.bid.amount)} תשובות נכונות ושונות.`;
        controls = `<div class="auction-verdict">${button("auction-success", "כן, הצליחו")}${button("auction-fail", "לא הצליחו", "light")}</div>`;
      }
    } else {
      status = state.result.winner ? `${score(1)} נק׳ · ${name(state.result.winner)}${state.result.winner === state.me ? " (אתם)" : ""}` : "הסיבוב הסתיים בלי נקודות";
      detail = state.result.success === null ? "הנושא דולג." : `${state.automatic ? "אתגר אוטומטי" : "אתגר"} של ${name(state.challenger)} · היעד של ${name(state.speaker)} היה ${numberHTML(state.bid.amount)} תשובות. ${state.result.success ? "היעד הושג. נקודה למי שענה." : "היעד לא הושג. נקודה למי שאתגר."}`;
      if (state.result.judgedBy) detail += ` ההכרעה של ${esc(state.result.judgedBy)}.`;
      controls = host ? button("auction-next", state.round === state.roundCount ? "לתוצאות המשחק" : "לסיבוב הבא")
        : '<p class="auction-wait">ממתינים שהמארח ימשיך</p>';
    }
    const bid = state.bid ? `<div class="auction-leading">
      <div><strong>${bidding ? "ההצעה המובילה" : "היעד למענה"}</strong><span>${name(state.bid.player)}</span></div>
      <b>${numberHTML(state.bid.amount)} <span>תשובות</span></b></div>` : "";
    const active = bidding ? state.actor : ["auction-ready", "auction-speaking"].includes(state.phase) ? state.speaker : null;
    const tone = result && state.result.winner === state.me ? "good" : state.me === active ? "active" : "neutral";
    return withHeader(`<div class="auction-meta"><span>מכרז ידע · ${round}</span>${clock}</div>
      <section class="duel-question card auction-theme"><p class="duel-category">${esc(state.theme.topic)}</p><h1>${esc(state.theme.prompt)}</h1>
        ${bid}</section>
      <div class="game-callout" role="status" data-tone="${tone}"><strong>${status}</strong>
        ${detail ? `<p>${detail}</p>` : ""}</div>
      ${controls}${duelTrack(state, active)}`, settings);
  }

  function rivalExit(reason) {
    return { left: "היריב יצא מהמשחק", offline: "החיבור של היריב התנתק" }[reason];
  }

  function quickLobby(state) {
    return withHeader(`<h1>${gameNames[state.mode]}</h1>
      <div class="duel-hero card" data-game="${state.mode}">${gameCoverArt(state.mode)}</div>
      <h2 role="status">מחפשים יריב…</h2><p>המשחק יתחיל כשיצטרף עוד שחקן.</p>
      ${button("switch-solo", "משחק לבד בינתיים", "light")}`, {
      header: "plain-head", layout: "duel-screen", footer: button("leave", "ביטול החיפוש", "plain")
    });
  }

  function duelRoom(state) {
    const heading = `<h1>${gameNames[state.mode]}</h1>`;
    const leave = button("leave", state.phase === "lobby" ? "ביטול החיפוש" : "יציאה מהמשחק", "plain");
    const settings = { header: "plain-head", layout: `duel-screen trivia-screen trivia-${state.mode}`, footer: leave };
    if (state.phase === "duel-over") {
      const soloScore = state.mode !== "grid" && state.format === "solo";
      const winnerNames = state.players.filter(player => state.winners?.includes(player.id)).map(player => player.name);
      const summary = soloScore ? `הניקוד שלכם · ${numberHTML(state.players[0].score)}`
        : state.winners?.includes(state.me) ? "ניצחתם!" : winnerNames.length ? `הניצחון של ${esc(winnerNames.join(" ו־"))}` : "תיקו!";
      const reason = rivalExit(state.reason);
      const again = state.format === "solo" ? button("again", "משחק נוסף")
        : state.format === "quick" ? button("search-again", "חיפוש יריב חדש") : "";
      return withHeader(`${heading}<h2 class="duel-final">${summary}</h2>${reason ? `<p>${reason}</p>` : ""}
        ${duelTrack(state)}${state.board ? duelBoard(state) : ""}${matchReward(state)}${again}`, settings);
    }
    const countdown = state.phase === "duel-countdown";
    const revealing = ["grid-reveal", "confidence-reveal"].includes(state.phase);
    const clock = state.deadline ? `<span class="pill" data-clock aria-label="${revealing ? "שניות להמשך" : "שניות שנותרו"}"></span>` : "";
    const step = state.roundCount ? `שאלה ${state.round} מתוך ${state.roundCount}` : `תור ${state.round}`;
    return withHeader(`${heading}${duelTrack(state)}
      <div class="duel-timing">${countdown ? "מתחילים בעוד" : step}
        ${revealing ? "<span>· המשך בעוד</span>" : ""}${clock}</div>
      ${countdown ? "" : state.mode === "grid" ? gridPlay(state) : confidencePlay(state)}`, settings);
  }

  function render({ replay = false, resetScroll = false } = {}) {
    stopTimelineDrag();
    const active = document.activeElement;
    const timelineFocus = active?.closest(".timeline-event")?.dataset.timelineIndex;
    const focus = active?.id;
    const periodFocus = active?.dataset.period;
    const duelFocus = ["cell", "grid-answer", "confidence-pick"].find(name => active?.hasAttribute(`data-${name}`));
    const openMenus = Array.from(app.querySelectorAll("details[open]"), menu => menu.className);
    const standingsOpen = !resetScroll && document.getElementById("game-standings-toggle")?.getAttribute("aria-expanded") === "true";
    let markup;
    if (!tv) document.title = `אסימון · ${gameNames[screen === "room" && model ? model.mode : landing] || "כל המשחקים"}`;
    if (tv) markup = stage(model);
    else if (screen === "home") markup = home();
    else if (screen === "rules") {
      const mode = selectedGame || landing;
      markup = mode === "who" ? whoRules() : mode === "between" ? rules() :
        withHeader(`<h1>${gameNames[mode]}</h1>${guide(mode)}`, { back: true });
    }
    else if (screen === "create" || screen === "join") markup = joinForm();
    else if (screen === "profile") markup = profile();
    else if (screen === "edit") markup = editProfile();
    else if (screen === "leaders") markup = leaders();
    else if (!model) markup = withHeader('<p>נכנסים לחדר…</p>');
    else if (model.phase === "lobby") markup = model.format === "quick" ? quickLobby(model) : lobby(model);
    else if (model.mode === "auction") markup = auctionRoom(model);
    else if (model.mode === "timeline") markup = timelineRoom(model);
    else if (duelModes.includes(model.mode) || model.mode === "who" && model.format !== "invite") markup = duelRoom(model);
    else if (model.phase === "between-start") markup = withHeader(`<h1>בין לבין</h1>${duelTrack(model)}
      <div class="duel-timing">מתחילים בעוד <span class="pill" data-clock></span></div>`,
      { header: "plain-head", layout: "duel-screen", footer: leaveOpenPlay(model) });
    else if (model.mode === "who") markup = whoScreen(model);
    else if (model.phase === "topic") markup = category(model);
    else if (model.phase === "guess" || model.phase === "tighten") markup = guessScreen(model);
    else if (model.phase === "reveal") markup = reveal(model);
    else markup = podium(model);
    app.classList.toggle("animated", replay);
    app.innerHTML = markup;
    const lock = document.getElementById("confidence-lock");
    if (lock) {
      lock.disabled = !picks.size;
      document.getElementById("confidence-skip").hidden = !!picks.size;
    }
    const games = app.querySelector(".games-list");
    if (games) {
      centerGame(games, selectedGame);
      games.addEventListener("scroll", () => selectCenteredGame(games), { passive: true });
    }
    if (!resetScroll) {
      for (const menu of app.querySelectorAll("details")) menu.open = openMenus.includes(menu.className);
    }
    if (standingsOpen) toggleGameStandings();
    if (replay) {
      for (const face of app.querySelectorAll(".celebrating-face")) {
        setTimeout(() => { if (face.isConnected) face.classList.add("on"); }, 390);
      }
    }
    if (focus === "guess-number" || focus === "nickname" || focus === "room-code") {
      const input = document.getElementById(focus);
      input?.focus({ preventScroll: true });
      input?.setSelectionRange(input.value.length, input.value.length);
    }
    if (!resetScroll && focus === "game-standings-toggle") document.getElementById(focus)?.focus({ preventScroll: true });
    if (!resetScroll && focus === "leader-mode") document.getElementById(focus)?.focus({ preventScroll: true });
    if (!resetScroll && periodFocus) app.querySelector(`[data-period="${periodFocus}"]`)?.focus({ preventScroll: true });
    if (!resetScroll && duelFocus) {
      app.querySelector(`[data-${duelFocus}="${active.getAttribute(`data-${duelFocus}`)}"]`)?.focus({ preventScroll: true });
    }
    if (!resetScroll && timelineFocus !== undefined) {
      app.querySelector(`[data-timeline-index="${timelineFocus}"] button`)?.focus({ preventScroll: true });
    }
    if (resetScroll) {
      window.scrollTo(0, 0);
      if (duelFocus || focus === "duel-next") app.querySelector("[data-game-focus]")?.focus({ preventScroll: true });
    }
    updateClock();
  }

  function toggleGameStandings() {
    const button = document.getElementById("game-standings-toggle");
    const panel = document.getElementById("game-standings-panel");
    if (!button || !panel) return;
    panel.hidden = !panel.hidden;
    button.setAttribute("aria-expanded", String(!panel.hidden));
  }

  function updateClock() {
    const clock = app.querySelector("[data-clock]");
    if (clock && model?.deadline) {
      const left = Math.max(0, Math.ceil((model.deadline - Date.now() - clockOffset) / 1000));
      clock.textContent = model.mode === "who" ? `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}` : left;
      clock.classList.toggle("urgent", left <= 5);
      const pass = document.getElementById("who-pass");
      if (pass) {
        pass.hidden = left <= 55;
        pass.textContent = `החלפת דמות · עוד ${Math.max(0, left - 55)} שנ׳`;
      }
    }
  }

  async function api(path, value, secret) {
    let response;
    try {
      response = await fetch(`/api/between${path}`, {
        method: value === undefined ? "GET" : "POST",
        headers: { ...(value === undefined ? {} : { "content-type": "application/json" }), ...(secret ? { authorization: `Bearer ${secret}` } : {}) },
        body: value === undefined ? undefined : JSON.stringify(value),
        signal: AbortSignal.timeout(9000)
      });
    } catch { throw new Error("network"); }
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "server_error");
    return result;
  }

  function accept(state) {
    const before = model;
    model = state;
    clockOffset = (state.now || Date.now()) - Date.now();
    const rosterKey = state.phase === "lobby" ? state.players.map(player => player.id).join(",") : "";
    const key = `${state.phase}:${state.bid?.amount ?? ""}:${state.round}:${state.turn?.number ?? ""}:${!!state.entry}:${state.entry?.tier ?? ""}:${rosterKey}`;
    if (before?.round !== state.round || before?.phase === "lobby") {
      picks.clear();
      timelineOrder = [];
      timelineSelection = null;
      Object.assign(draft, { guess: "", tier: null, topic: "" });
    }
    if (screen !== "room" && !tv) return;
    const serialized = JSON.stringify({ ...state, now: 0 });
    const justWaiting = before?.phase === "guess" && state.phase === "guess" && before.round === state.round && !state.entry && !tv;
    const stillDragging = timelineDrag && before?.round === state.round && state.phase === "confidence-pick" && !state.entry;
    if (stillDragging && !error) { updateClock(); return; }
    if (serialized !== version && (!justWaiting || error)) {
      const replay = key !== replayKey;
      if (replay && before) {
        if (state.phase === "lobby" && state.players.length > before.players.length) window.SFX?.play("join");
        if (state.phase === "topic") window.SFX?.play(before.phase === "lobby" ? "start" : "deal");
        if (state.phase === "guess") window.SFX?.play(state.entry ? "aim" : "go");
        if (state.phase === "reveal") {
          window.SFX?.play("land");
          const sound = state.roundWinners?.length ? "correct" : "nobody";
          setTimeout(() => { if (model?.phase === "reveal" && model.round === state.round) window.SFX?.play(sound); }, 450);
        }
        if (state.phase === "over") window.SFX?.play("win");
        if (state.phase === "who-active") window.SFX?.play("deal");
        if (state.phase === "who-turn-result") window.SFX?.play(state.turn.elapsed === null ? "nobody" : "correct");
        if (state.phase === "who-reveal" && state.placements.length) window.SFX?.play("win");
        if (state.phase === "grid-answer") window.SFX?.play("deal");
        if (state.phase === "grid-reveal") window.SFX?.play(state.results.correct ? "correct" : "nobody");
        if (state.phase === "confidence-pick" && before.round !== state.round) window.SFX?.play("deal");
        if (state.phase === "confidence-reveal") {
          const result = state.results.find(row => row.id === state.me);
          window.SFX?.play(result?.points > 0 ? "correct" : "land");
        }
        if (state.phase === "auction-speaking") window.SFX?.play("go");
        if (state.phase === "auction-result") window.SFX?.play(state.result.winner ? "correct" : "nobody");
        if (["duel-over", "auction-over"].includes(state.phase) && state.winners?.includes(state.me)) window.SFX?.play("win");
      }
      const resetScroll = !tv && (before?.phase !== state.phase || before?.round !== state.round ||
        before?.turn?.number !== state.turn?.number || (!before?.entry && !!state.entry));
      render({ replay, resetScroll });
      replayKey = key;
    }
    version = serialized;
    updateClock();
  }

  async function poll(force = false) {
    if (!roomCode || (!tv && !seat) || polling || (busy && !force)) return;
    polling = true;
    const current = epoch;
    try {
      const result = await api(`/rooms/${roomCode}`, undefined, seat?.token);
      if (current !== epoch) return;
      if (error === errors.network) { error = ""; version = ""; }
      accept(result);
    } catch (problem) {
      if (current !== epoch) return;
      if (!tv && ["no_room", "no_seat"].includes(problem.message)) {
        const wasQuickSearch = model?.format === "quick" && model.phase === "lobby";
        keepSeat(null);
        model = null;
        screen = wasQuickSearch || problem.message === "no_room" && Object.hasOwn(gameNames, selectedGame || landing) ? "home" : "join";
        if (screen === "home") roomCode = "";
      }
      const nextError = errors[problem.message] || "הייתה תקלה. אפשר לנסות שוב.";
      if (error !== nextError) {
        error = nextError;
        render();
      }
    } finally { polling = false; }
  }

  async function action(type, fields = {}) {
    if (busy || !seat) return;
    busy = true;
    error = "";
    epoch++;
    try {
      const result = await api(`/rooms/${roomCode}/action`, { type, ...fields }, seat.token);
      if (type === "leave") {
        keepSeat(null); model = null; roomCode = ""; screen = "home"; version = ""; render({ resetScroll: true });
      } else {
        version = "";
        accept(result);
      }
      return true;
    } catch (problem) {
      error = errors[problem.message] || "הפעולה לא הצליחה. נסו שוב.";
      render();
    } finally { busy = false; }
  }

  async function enterDuel(mode, format) {
    if (busy || mode === "auction" || !Object.hasOwn(gameNames, mode)) return;
    if (duelRequest?.mode !== mode || duelRequest.format !== format) {
      const bytes = crypto.getRandomValues(new Uint8Array(16));
      const requestId = Array.from(bytes, value => value.toString(16).padStart(2, "0")).join("");
      duelRequest = { mode, format, requestId };
    }
    busy = true;
    error = "";
    try {
      const acquired = await api("/create", duelRequest);
      duelRequest = null;
      keepSeat(acquired);
      selectedGame = mode;
      roomCode = acquired.code;
      screen = "room";
      picks.clear();
      render({ resetScroll: true });
      await poll(true);
    } catch (problem) {
      error = errors[problem.message] || "לא הצלחנו להיכנס למשחק. אפשר לנסות שוב.";
      render();
    } finally { busy = false; }
  }

  function visit(target) {
    screen = target;
    error = "";
    if (target === "create" || target === "join") {
      draft.name = "";
      draft.face = "";
    }
    render({ replay: true, resetScroll: true });
  }

  async function openData(target) {
    const requestId = ++dataRequest;
    const key = target === "leaders" ? `${period}:${leaderMode}` : "";
    const cached = key ? leaderCache.get(key) : null;
    if (screen !== target) {
      data = cached ? cached.value : null;
      visit(target);
    } else if (cached) {
      data = cached.value;
      error = "";
      render();
      if (Date.now() - cached.at < 15_000) return;
    } else if (target !== "leaders") {
      data = null;
      error = "";
      render();
    }
    const request = target === "leaders" ? `/leaders?period=${period}&mode=${leaderMode}` : "/profile";
    try {
      const result = await api(request);
      if (key) leaderCache.set(key, { at: Date.now(), value: result });
      if (screen === target && requestId === dataRequest) { data = result; render(); }
    } catch (problem) {
      if (screen === target && requestId === dataRequest) { error = errors[problem.message] || "הטעינה לא הצליחה."; render(); }
    }
  }

  function markChoice(attribute, value) {
    app.querySelectorAll(`button[data-${attribute}]`).forEach(button => {
      const selected = button.dataset[attribute] === String(value);
      button.setAttribute("aria-pressed", selected);
      if (attribute === "face") {
        if (selected && button.classList.contains("on")) {
          button.classList.remove("on");
          void button.offsetWidth;
        }
        button.classList.toggle("on", selected);
      }
    });
  }

  function selectGame(mode) {
    if (mode === selectedGame) return;
    selectedGame = mode;
    app.querySelector(".games-panel").dataset.roomOnly = mode === "auction";
    document.getElementById("game-intro").textContent = instructions[mode];
    markChoice("game", mode);
    app.querySelectorAll("[data-game-page]").forEach(page => {
      page.setAttribute("aria-current", page.dataset.gamePage === mode);
    });

  }

  function horizontalCenter(element) {
    const box = element.getBoundingClientRect();
    return box.left + box.width / 2;
  }

  function centerGame(list, mode) {
    const cover = list.querySelector(`[data-game="${mode}"]`);
    if (cover) list.scrollLeft += horizontalCenter(cover) - horizontalCenter(list);
  }

  function selectCenteredGame(list) {
    if (!list.isConnected) return;
    const center = horizontalCenter(list);
    let closest = null;
    let distance = Infinity;
    for (const cover of list.children) {
      const offset = Math.abs(horizontalCenter(cover) - center);
      if (offset >= distance) continue;
      closest = cover;
      distance = offset;
    }
    if (closest) selectGame(closest.dataset.game);
  }

  function refreshGuess() {
    document.getElementById("guess-number").style.setProperty("--guess-length", draft.guess.length || 2);
    app.querySelectorAll("[data-tier]").forEach(button => {
      const width = model.question.widths[Number(button.dataset.tier)];
      const value = button.querySelector(".range-value");
      value.textContent = rangePreview(draft.guess === "" ? null : Number(draft.guess), width);
    });
    document.getElementById("lock").disabled = draft.guess === "" || draft.tier === null || Number(draft.guess) > 1_000_000_000;
    document.getElementById("selected-scale").innerHTML = selectedScale(
      draft.guess === "" ? null : Number(draft.guess), draft.tier, model.question.widths);
  }

  async function shareInvite() {
    const name = gameNames[model.mode];
    const url = joinURL(roomCode, model.mode);
    try {
      await navigator.share({ title: `אסימון · ${name}`, text: `בואו לשחק ${name} באסימון! קוד החדר ${roomCode}`, url });
    } catch (problem) {
      if (problem.name !== "AbortError") await copy(url);
    }
  }

  async function copy(text) {
    const status = document.getElementById("share-result");
    if (!status) return;
    try { await navigator.clipboard.writeText(text); status.textContent = "הקישור הועתק"; }
    catch { status.textContent = text; }
  }

  function currentTimelineOrder() {
    return timelineOrder.length ? timelineOrder : model.question.events.map(event => event.index);
  }

  function moveTimelineCard(item, position) {
    const list = item.parentElement;
    const cards = [...list.children];
    const from = cards.indexOf(item);
    if (position < 0 || position >= cards.length || from === position) return false;
    const neighbors = cards.filter(card => card !== item);
    const animate = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const tops = animate ? neighbors.map(card => card.getBoundingClientRect().top) : [];
    neighbors.forEach(card => card.getAnimations().forEach(animation => animation.cancel()));
    list.insertBefore(item, neighbors[position] ?? null);
    if (animate) {
      neighbors.forEach((card, index) => {
        const change = tops[index] - card.getBoundingClientRect().top;
        if (change) card.animate([{ transform: `translateY(${change}px)` }, { transform: "none" }],
          { duration: 210, easing: "cubic-bezier(.22,.75,.25,1)" });
      });
    }
    return true;
  }

  function saveTimelineOrder(item) {
    timelineOrder = [...item.parentElement.children].map(card => Number(card.dataset.timelineIndex));
    const position = timelineOrder.indexOf(Number(item.dataset.timelineIndex)) + 1;
    document.getElementById("timeline-announcement").textContent =
      `${item.textContent} הועבר למקום ${position} מתוך ${timelineOrder.length}`;
  }

  function selectTimelineCard(index) {
    timelineSelection = index;
    app.querySelectorAll(".timeline-event button").forEach(button =>
      button.setAttribute("aria-pressed", Number(button.parentElement.dataset.timelineIndex) === index));
  }

  function stopTimelineDrag(commit = false) {
    if (!timelineDrag) return;
    const { pointer, item, from, ghost } = timelineDrag;
    timelineDrag = null;
    if (app.hasPointerCapture(pointer)) app.releasePointerCapture(pointer);
    if (!ghost) return;

    if (commit) saveTimelineOrder(item);
    else moveTimelineCard(item, from);
    item.classList.remove("timeline-placeholder");
    if (commit && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const { top, left } = item.getBoundingClientRect();
      const animation = ghost.animate([
        { transform: ghost.style.transform, opacity: 1 },
        { transform: `translate3d(${left}px, ${top}px, 0)`, opacity: 0 }
      ], { duration: 175, easing: "cubic-bezier(.2,.7,.3,1)" });
      animation.finished.then(() => ghost.remove(), () => ghost.remove());
    } else ghost.remove();
  }

  app.addEventListener("pointerdown", event => {
    const item = event.target.closest("button.timeline-card")?.parentElement;
    if (!item || !event.isPrimary || event.button !== 0 || busy || timelineDrag) return;
    const card = item.firstElementChild;
    const bounds = card.getBoundingClientRect();
    timelineDrag = {
      pointer: event.pointerId, item, from: [...item.parentElement.children].indexOf(item),
      x: event.clientX, y: event.clientY, bounds, ghost: null
    };
  });

  app.addEventListener("pointermove", event => {
    const drag = timelineDrag;
    if (drag?.pointer !== event.pointerId) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (!drag.ghost) {
      if (Math.hypot(dx, dy) < 6) return;
      app.setPointerCapture(event.pointerId);
      selectTimelineCard(null);
      const ghost = document.createElement("div");
      ghost.className = "card timeline-card timeline-floating";
      ghost.setAttribute("aria-hidden", "true");
      ghost.textContent = drag.item.textContent;
      ghost.style.width = `${drag.bounds.width}px`;
      ghost.style.height = `${drag.bounds.height}px`;
      app.append(ghost);
      drag.ghost = ghost;
      drag.item.classList.add("timeline-placeholder");
    }

    const top = drag.bounds.top + dy;
    drag.ghost.style.transform = `translate3d(${drag.bounds.left + dx}px, ${top}px, 0) rotate(-1.5deg) scale(1.025)`;
    const list = drag.item.parentElement;
    const center = top + drag.bounds.height / 2 - list.getBoundingClientRect().top;
    const position = [...list.children].filter(card => card !== drag.item && center > card.offsetTop + card.offsetHeight / 2).length;
    moveTimelineCard(drag.item, position);
  });

  // The capture target stays mounted while cards change positions.
  window.addEventListener("pointerup", event => {
    if (timelineDrag?.pointer === event.pointerId) stopTimelineDrag(true);
  });
  app.addEventListener("pointercancel", event => {
    if (timelineDrag?.pointer === event.pointerId) stopTimelineDrag();
  });
  app.addEventListener("lostpointercapture", event => {
    if (event.target === app && timelineDrag?.pointer === event.pointerId) stopTimelineDrag();
  });

  app.addEventListener("keydown", event => {
    const item = event.target.closest("button.timeline-card")?.parentElement;
    if (!item || busy || timelineDrag || !["ArrowUp", "ArrowDown", "Escape"].includes(event.key)) return;
    event.preventDefault();
    selectTimelineCard(null);
    if (event.key === "Escape") return;
    const cards = [...item.parentElement.children];
    const position = cards.indexOf(item) + (event.key === "ArrowUp" ? -1 : 1);
    if (moveTimelineCard(item, position)) {
      saveTimelineOrder(item);
      item.firstElementChild.focus();
    }
  });

  app.addEventListener("click", async event => {
    const google = event.target.closest("a.google");
    if (google) google.href = googleURL();
    const button = event.target.closest("button");
    if (!button) return;
    const id = button.id;
    if (button.dataset.face) {
      draft.face = button.dataset.face; markChoice("face", draft.face);
    } else if (button.dataset.game || button.dataset.gamePage) {
      const mode = button.dataset.game || button.dataset.gamePage;
      selectGame(mode);
      centerGame(app.querySelector(".games-list"), mode);
    } else if (button.matches(".timeline-card") && !busy) {
      const target = button.parentElement;
      const index = Number(target.dataset.timelineIndex);
      if (timelineSelection === null || timelineSelection === index) {
        selectTimelineCard(timelineSelection === index ? null : index);
      } else {
        const cards = [...target.parentElement.children];
        const item = cards.find(card => Number(card.dataset.timelineIndex) === timelineSelection);
        selectTimelineCard(null);
        if (moveTimelineCard(item, cards.indexOf(target))) saveTimelineOrder(item);
        item.firstElementChild.focus();
      }
    } else if (id === "timeline-lock" && !timelineDrag) {
      await action("confidence-answer", { picks: currentTimelineOrder(), round: model.round });
    } else if (button.dataset.auctionBid) {
      await action("auction-bid", { amount: Number(button.dataset.auctionBid), round: model.round });
    } else if (id === "auction-success" || id === "auction-fail") {
      await action("auction-judge", { success: id === "auction-success", round: model.round });
    } else if (id.startsWith("auction-")) {
      await action(id, { round: model.round });
    } else if (button.dataset.cell !== undefined) {
      await action("grid-cell", { cell: Number(button.dataset.cell), round: model.round });
    } else if (button.dataset.gridAnswer !== undefined) {
      await action("grid-answer", { pick: Number(button.dataset.gridAnswer), round: model.round });
    } else if (button.dataset.confidencePick !== undefined) {
      const pick = Number(button.dataset.confidencePick);
      if (model.mode === "who") {
        await action("confidence-answer", { picks: [pick], round: model.round });
        return;
      }
      if (picks.has(pick)) picks.delete(pick);
      else picks.add(pick);
      button.setAttribute("aria-pressed", picks.has(pick));
      const lock = document.getElementById("confidence-lock");
      lock.innerHTML = confidenceLockLabel();
      lock.disabled = !picks.size;
      document.getElementById("confidence-skip").hidden = !!picks.size;
    } else if (id === "confidence-skip" && !picks.size) {
      await action("confidence-answer", { picks: [], round: model.round });
    } else if (id === "confidence-lock" && picks.size) {
      await action("confidence-answer", { picks: [...picks], round: model.round });
    } else if (id === "duel-next") {
      await action(id, { round: model.round });
    } else if (id === "duel-quick" || id === "duel-solo") {
      await enterDuel(selectedGame || landing, id === "duel-quick" ? "quick" : "solo");
    } else if (id === "switch-solo" || id === "search-again") {
      const mode = model.mode;
      if (await action("leave")) await enterDuel(mode, id === "switch-solo" ? "solo" : "quick");
    } else if (button.dataset.topic) {
      draft.topic = button.dataset.topic; markChoice("topic", draft.topic);
      document.getElementById("pick-topic").disabled = false;
    } else if (button.dataset.tier !== undefined) {
      draft.tier = Number(button.dataset.tier); markChoice("tier", draft.tier); refreshGuess();
    } else if (button.dataset.period) {
      period = button.dataset.period; await openData("leaders");
    } else if (id === "game-standings-toggle") {
      toggleGameStandings();
    } else if (["join", "create", "rules"].includes(id)) {
      visit(id);
    } else if (id === "google-unavailable") {
      error = "כניסה עם Google עדיין אינה מוגדרת בשרת הזה."; render();
    } else if (id === "back") {
      if (screen === "edit") await openData("profile");
      else { visit(seat ? "room" : "home"); }
    } else if (id === "leaders" || id === "profile") {
      if (id === "leaders") leaderMode = selectedGame || landing;
      await openData(id);
    } else if (id === "data-retry") {
      await openData(screen);
    } else if (id === "edit-profile") {
      draft.name = data.profile.name; draft.face = data.profile.face; visit("edit");
    } else if (id === "logout") {
      try { await api("/auth/logout", {}); session.profile = null; visit(seat ? "room" : "home"); }
      catch { error = "ההתנתקות לא הצליחה."; render(); }
    } else if (id === "share-join") {
      await shareInvite();
    } else if (id === "copy-join" || id === "copy-tv") {
      await copy(id === "copy-join" ? joinURL(roomCode, model.mode) : tvURL(roomCode));
    } else if (id === "plus" || id === "minus") {
      const delta = id === "plus" ? 1 : -1;
      draft.guess = String(Math.min(1_000_000_000, Math.max(0, Number(draft.guess) + delta)));
      document.getElementById("guess-number").value = draft.guess;
      refreshGuess();
    } else if (id === "pick-topic") {
      await action("topic", { topic: draft.topic });
    } else if (id === "lock") {
      await action("guess", { number: Number(draft.guess), tier: draft.tier });
    } else if (id === "tighten" || id === "keep") {
      await action("tighten", { shrink: id === "tighten" });
    } else if (button.dataset.whoChoice !== undefined) {
      await action("who-choose", { identity: model.options[Number(button.dataset.whoChoice)], round: model.round, turn: model.turn.number, attempt: model.turn.attempt });
    } else if (["who-pass", "who-start", "who-hint", "who-solved", "who-missed", "who-continue"].includes(id)) {
      await action(id, { round: model.round, turn: model.turn.number, attempt: model.turn.attempt });
    } else if (id === "who-next" || id === "who-lobby") {
      await action(id, { round: model.round });
    } else if (["start", "next", "again", "leave"].includes(id)) {
      await action(id);
    }
  });

  app.addEventListener("change", event => {
    if (event.target.id !== "leader-mode") return;
    leaderMode = event.target.value;
    void openData("leaders");
  });

  app.addEventListener("input", event => {
    if (event.target.id === "room-code") {
      roomCode = codeOf(event.target.value); event.target.value = roomCode;
      app.querySelectorAll(".code-slot").forEach((slot, i) => {
        const value = roomCode[i] || "";
        if (slot.textContent === value) return;
        slot.classList.remove("stamped");
        slot.textContent = value;
        if (value) { void slot.offsetWidth; slot.classList.add("stamped"); }
      });
    } else if (event.target.id === "nickname") {
      draft.name = event.target.value;
    } else if (event.target.id === "guess-number") {
      draft.guess = event.target.value.replace(/\D/g, "").slice(0, 10);
      event.target.value = draft.guess; refreshGuess();
    }
  });

  app.addEventListener("submit", async event => {
    event.preventDefault();
    if (busy) return;
    if (event.target.id === "tv-form") {
      if (roomCode.length === 4) {
        history.replaceState(null, "", `/between/tv?room=${roomCode}`);
        error = ""; await poll();
      }
      return;
    }
    busy = true;
    error = "";
    const submittingPage = screen;
    try {
      if (event.target.id === "profile-form") {
        const result = await api("/profile", { name: draft.name, face: draft.face });
        session.profile = result.profile;
        data = result; visit("profile");
      } else if (event.target.id === "seat-form") {
        const mode = landing === "games" ? selectedGame : landing;
        if (submittingPage === "create" && !mode) return visit("home");
        const acquired = await api(submittingPage === "create" ? "/create" : "/join", {
          code: roomCode, name: draft.name, face: draft.face, mode
        });
        keepSeat(acquired); roomCode = acquired.code; screen = "room";
        history.replaceState(null, "", path);
        render(); await poll(true);
      }
    } catch (problem) {
      error = errors[problem.message] || "הפעולה לא הצליחה. נסו שוב.";
      busy = false; render();
    } finally { busy = false; }
  });

  if (seat && (!roomCode || roomCode === seat.code)) { roomCode = seat.code; screen = "room"; }
  else if (seat) keepSeat(null);

  if (tv) document.body.classList.add("theatre");
  render({ replay: true });
  api("/session").then(result => {
    session = { ...session, ...result };
    render();
  }).catch(() => {});
  poll();
  setInterval(poll, 950);
  setInterval(updateClock, 200);
})();
