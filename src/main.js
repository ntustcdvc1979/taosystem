import "./style.css";
import { handleInAppBrowser } from "./inapp.js";
import { createTagEditor, bindPick } from "./tageditor.js";
import {
  initClassroom,
  startClassroom,
  stopClassroom,
  syncProfileFromDao,
  refreshDaoNames,
  classTouchDates,
} from "./classroom.js";
import { auth, db } from "./firebase.js";
import {
  getSharedApiKey,
  generateSuggestion,
  chatWithAgent,
  suggestInvitees,
  assessHeat,
} from "./ai.js";
import {
  onAuthStateChanged,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
} from "firebase/auth";
import {
  collection,
  addDoc,
  updateDoc,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  setDoc,
  onSnapshot,
  serverTimestamp,
  query,
  where,
  orderBy,
  limit,
} from "firebase/firestore";

// 從 LINE 等 App 內建瀏覽器點進來的話，先想辦法轉到系統瀏覽器（Google 登入不接受內建瀏覽器）
handleInAppBrowser();

// 資料一律放在自己道務單位底下（units/{unitId}/…），路徑本身就是隔離邊界：
// 查詢天然只看得到自己單位的資料，不會出現「規則擋得住但查詢整批失敗」的問題。
const ENTRIES_COLLECTION = "entries";
const PERSONAL_COLLECTION = "personalEntries"; // 個人名單，只有建立者本人看得到
const CHAT_COLLECTION = "chatHistories"; // 每位使用者一份，文件 ID = 使用者 uid
const EVENTS_COLLECTION = "events"; // 近期活動（名稱、日期、類型）
const LINKS_COLLECTION = "memberLinks"; // 帳號 ↔ 名單對應
// 綁定用的姓名索引：只放姓名與系級，同單位都讀得到（身分階梯不擋這裡），
// 這樣看不到高階名單的人也能找到自己那一筆來綁定。
const ROSTER_INDEX_COLLECTION = "rosterIndex";
// 誰更新了什麼的流水帳。兩個系統分開存，因為權限不同：
// 道務那份還要依「對象的身分」分路徑，才擋得住身分階梯（見 firestore.rules）。
const DAO_UPDATES_COLLECTION = "daoUpdates";
const CLASS_UPDATES_COLLECTION = "classUpdates";

let myUnitId = null;
let myUnitName = "";
let myEntryId = null; // 這支帳號綁定到名單中的哪一位
let myEntryName = ""; // 那一筆的名字（自己那筆常常因為同階而讀不到，名字改從索引取）
let myRank = 0; // 道務身分（4 點傳師／3 講師／2 成全組長／1 組員／0 沒有道務權限）
let myClassRank = 0; // 班務身分（4 點傳師／3 講師／2 班務組長／1 班務人員／0 沒有班務權限）
let viewRank = 1; // 目前用哪個身分在看名單（不會超過 myRank）

// units/{unitId}/{name} 的集合參考
function unitCol(name) {
  return collection(db, "units", myUnitId, name);
}
function unitDoc(name, id) {
  return doc(db, "units", myUnitId, name, id);
}

// ---------- DOM refs ----------
const loginView = document.getElementById("login-view");
const appView = document.getElementById("app-view");
const googleLoginBtn = document.getElementById("google-login-btn");
const loginError = document.getElementById("login-error");
const currentUserLabel = document.getElementById("current-user");
const logoutBtn = document.getElementById("logout-btn");

const searchInput = document.getElementById("search-input");
const filterStatus = document.getElementById("filter-status");
const filterScope = document.getElementById("filter-scope");
const filterContact = document.getElementById("filter-contact");
const sortSelect = document.getElementById("sort-by");
const rosterExportBtn = document.getElementById("roster-export-btn");

// 更新動態
const updatesBtn = document.getElementById("updates-btn");
const updatesModal = document.getElementById("updates-modal");
const updatesCloseBtn = document.getElementById("updates-close-btn");
const updatesList = document.getElementById("updates-list");
const updatesFilterWho = document.getElementById("updates-filter-who");
const updatesFilterKind = document.getElementById("updates-filter-kind");
const updatesTitle = document.getElementById("updates-title");
const updatesHint = document.getElementById("updates-hint");
const updatesWarn = document.getElementById("updates-warn");
const updatesCount = document.getElementById("updates-count");
const unitNameLabel = document.getElementById("unit-name");
const bindMeBtn = document.getElementById("bind-me-btn");

// 趨勢分析
const trendBtn = document.getElementById("trend-btn");
const trendView = document.getElementById("trend-view");
const tagBar = document.getElementById("tag-bar");
const strategyBtn = document.getElementById("strategy-btn");
const strategyView = document.getElementById("strategy-view");
const trendFilterBar = document.getElementById("trend-filter-bar");
const trendFilterLabel = document.getElementById("trend-filter-label");
const trendFilterClear = document.getElementById("trend-filter-clear");
const trendUnit = document.getElementById("trend-unit");
const trendExportBtn = document.getElementById("trend-export-btn");
const trendCharts = document.getElementById("trend-charts");
const trendPersonPanel = document.getElementById("trend-person");
const trendPersonTitle = document.getElementById("trend-person-title");
const trendPersonClose = document.getElementById("trend-person-close");
const trendPersonUnit = document.getElementById("trend-person-unit");
const trendPersonChart = document.getElementById("trend-person-chart");
const trendPersonRecords = document.getElementById("trend-person-records");
const trendPersonNow = document.getElementById("trend-person-now");

// 使用者管理（成全組長以上才看得到）
const membersBtn = document.getElementById("members-btn");
const membersModal = document.getElementById("members-modal");
const membersCloseBtn = document.getElementById("members-close-btn");
const membersUnitName = document.getElementById("members-unit-name");
const membersList = document.getElementById("members-list");
const membersStatus = document.getElementById("members-status");
const newMemberEmail = document.getElementById("new-member-email");
const newMemberRole = document.getElementById("new-member-role");
const newMemberClassRole = document.getElementById("new-member-class-role");
const addMemberBtn = document.getElementById("add-member-btn");
const memberSearch = document.getElementById("member-search");
const membersCount = document.getElementById("members-count");

// 身分（權限階梯）
const viewRankWrap = document.getElementById("view-rank-wrap");
const viewRankSelect = document.getElementById("view-rank");
const fieldRoleWrap = document.getElementById("field-role-wrap");
const fieldRole = document.getElementById("field-role");

// 綁定自己的對話框
const bindModal = document.getElementById("bind-modal");
const bindSearch = document.getElementById("bind-search");
const bindResults = document.getElementById("bind-results");
const bindStatus = document.getElementById("bind-status");
const bindCloseBtn = document.getElementById("bind-close-btn");
const bindModalTitle = document.getElementById("bind-modal-title");
const bindSelfHint = document.getElementById("bind-self-hint");
const bindMissingHint = document.getElementById("bind-missing-hint");
const bindCurrent = document.getElementById("bind-current");
const bindCurrentName = document.getElementById("bind-current-name");
const bindUnbindBtn = document.getElementById("bind-unbind-btn");
const toggleViewBtn = document.getElementById("toggle-view-btn");
const toggleStrategy = document.getElementById("toggle-strategy");
const toggleActions = document.getElementById("toggle-actions");
const toggleUpcoming = document.getElementById("toggle-upcoming");
const toggleMethod = document.getElementById("toggle-method");
const aiHeatBtn = document.getElementById("ai-heat-btn");
aiHeatBtn.classList.remove("hidden"); // 預設就是熱度模式
const tagFilterList = document.getElementById("tag-filter-list");
const tagFilterAll = document.getElementById("tag-filter-all");
const tagModeBtn = document.getElementById("tag-mode-btn");

// 成全熱度對話框
const heatModal = document.getElementById("heat-modal");
const heatModalName = document.getElementById("heat-modal-name");
const heatModalCurrent = document.getElementById("heat-modal-current");
const heatOptions = document.getElementById("heat-options");
const heatModalReason = document.getElementById("heat-modal-reason");
const heatAiOneBtn = document.getElementById("heat-ai-one-btn");
const heatModalStatus = document.getElementById("heat-modal-status");
const heatCloseBtn = document.getElementById("heat-close-btn");

// 近兩週活動提醒
const upcomingNotice = document.getElementById("upcoming-notice");
const noticeList = document.getElementById("notice-list");
const noticeDismissBtn = document.getElementById("notice-dismiss");

// 活動結束後回報參與狀況
const reportNotice = document.getElementById("report-notice");
const reportNoticeList = document.getElementById("report-notice-list");
const reportModal = document.getElementById("report-modal");
const eventReportBtn = document.getElementById("event-report-btn");
const reportCloseBtn = document.getElementById("report-close-btn");
const reportEventLabel = document.getElementById("report-event");
const reportList = document.getElementById("report-list");
const reportStatus = document.getElementById("report-status");
const reportProgressEl = document.getElementById("report-progress");
const reportDoneBtn = document.getElementById("report-done-btn");
const NOTICE_DISMISS_KEY = "taosystem_notice_dismissed";
const addEntryBtn = document.getElementById("add-entry-btn");
const entriesList = document.getElementById("entries-list");

// 標籤篩選：點亮的標籤才會顯示，沒點亮的標籤帶有它的對象整張卡片就不出現。
// 名單與趨勢分析共用這一組設定。
// 每個道務單位一律有「團內幹部」這個標籤（就算還沒人用），預設不點亮；
// 其他標籤預設點亮。使用者調過之後依帳號記在這台裝置上。
const TAG_FILTER_KEY = "tagFilter";

// 選起來的標籤才顯示；一個都沒選＝全部顯示。
// 選了好幾個時有兩種算法：
//   "any"（預設）＝帶有其中任一個就算（標籤一 OR 標籤二…）
//   "all"＝每一個都要有（標籤一 AND 標籤二…）
// 選擇與模式都依帳號記在這台裝置上。
let selectedTags = new Set();
let tagMatchMode = "any";

// 依登入帳號分開存，共用電腦時不會互相蓋掉
function tagFilterKey() {
  const uid = auth.currentUser?.uid;
  return uid ? `${TAG_FILTER_KEY}:${uid}` : TAG_FILTER_KEY;
}

function loadTagFilter() {
  selectedTags = new Set();
  tagMatchMode = "any";
  try {
    const raw = localStorage.getItem(tagFilterKey());
    if (raw) {
      const saved = JSON.parse(raw);
      selectedTags = new Set(saved.selected || []);
      if (saved.mode === "all") tagMatchMode = "all";
    }
  } catch {
    // 存壞了就當作沒選
  }
}

function saveTagFilter() {
  try {
    localStorage.setItem(
      tagFilterKey(),
      JSON.stringify({ selected: [...selectedTags], mode: tagMatchMode })
    );
  } catch {
    // 無痕模式之類寫不進去就算了，只是這次不會記住
  }
}

// 卡片上每種紀錄顯示幾筆（其餘以「還有 N 筆」帶過）
const RECORD_PREVIEW_COUNT = 2;

// 名單檢視模式："heat"（成全熱度・參與度，預設）／"detail"（詳細卡片）
let viewMode = "heat";

// 卡片上要不要顯示「策略」「做法」「近期活動」與下面那排操作按鈕。兩種模式共用同一組開關，
// 依帳號記在這台裝置上——有人只想看指標，有人要照著做法跑。
const CARD_FIELDS_KEY = "taosystem_card_fields";
let showStrategy = true;
let showMethod = true;
let showActions = true;
let showUpcoming = true;

function cardFieldsKey() {
  const uid = auth.currentUser?.uid;
  return uid ? `${CARD_FIELDS_KEY}:${uid}` : CARD_FIELDS_KEY;
}

function loadCardFields() {
  showStrategy = true;
  showMethod = true;
  showActions = true;
  showUpcoming = true;
  try {
    const raw = localStorage.getItem(cardFieldsKey());
    if (raw) {
      const saved = JSON.parse(raw);
      showStrategy = saved.strategy !== false;
      showMethod = saved.method !== false;
      showActions = saved.actions !== false;
      showUpcoming = saved.upcoming !== false;
    }
  } catch {
    // 存壞了就用預設（全部顯示）
  }
  applyCardFieldToggles();
}

function saveCardFields() {
  try {
    localStorage.setItem(
      cardFieldsKey(),
      JSON.stringify({
        strategy: showStrategy,
        method: showMethod,
        actions: showActions,
        upcoming: showUpcoming,
      })
    );
  } catch {
    // 記不起來也不影響這次的顯示
  }
}

function applyCardFieldToggles() {
  toggleStrategy.checked = showStrategy;
  toggleMethod.checked = showMethod;
  toggleActions.checked = showActions;
  toggleUpcoming.checked = showUpcoming;
}

// 名單排序：自訂（拖曳出來的順序）／熱度／成全狀況。
// 兩種檢視模式、篩選之後都適用——手機拖不動卡片，只能靠這個。
// 跟策略／做法的開關一樣依帳號記在這台裝置上。
const SORT_KEY = "taosystem_sort";
let sortBy = "manual";

function sortKey() {
  const uid = auth.currentUser?.uid;
  return uid ? `${SORT_KEY}:${uid}` : SORT_KEY;
}

function loadSort() {
  sortBy = "manual";
  try {
    const saved = localStorage.getItem(sortKey());
    if (saved === "heat" || saved === "status") sortBy = saved;
  } catch {
    // 存壞了就用自訂順序
  }
  sortSelect.value = sortBy;
}

function saveSort() {
  try {
    localStorage.setItem(sortKey(), sortBy);
  } catch {
    // 記不起來也不影響這次的顯示
  }
}

// 成全狀況照表單上的選項排（那份清單本身就是進程順序），沒填的排最後
function statusIndex(entry) {
  const i = knownStatuses().indexOf(entry.status || "");
  return i < 0 ? Number.MAX_SAFE_INTEGER : i;
}

// 排序是穩定的：同熱度／同狀況的人維持原本的自訂順序
function sortEntries(list) {
  if (sortBy === "heat") return [...list].sort((a, b) => heat(b).level - heat(a).level);
  if (sortBy === "status") return [...list].sort((a, b) => statusIndex(a) - statusIndex(b));
  return list;
}

// 目前在哪一頁："roster"（名單，預設）／"trend"（趨勢分析）
let pageMode = "roster";

// ---------- 兩個系統：道務／班務 ----------
// 兩邊的名單、紀錄、頁面都各自獨立，只有標題列與使用者管理共用。
const SYSTEM_KEY = "system";
let currentSystem = "dao";

const systemDaoBtn = document.getElementById("system-dao");
const systemClassBtn = document.getElementById("system-class");
const daoView = document.getElementById("dao-view");
const classView = document.getElementById("class-view");
const appTitle = document.getElementById("app-title");

function systemKey() {
  const uid = auth.currentUser?.uid;
  return uid ? `${SYSTEM_KEY}:${uid}` : SYSTEM_KEY;
}

function showSystem(system) {
  const want = system === "class" ? "class" : "dao";
  // 沒被授權的系統進不去；兩邊都沒授權的帳號在登入時就被擋掉了
  const allowed = (s) => (s === "class" ? myClassRank : myRank) >= 1;
  if (!allowed(want)) {
    alert(
      want === "class"
        ? "你沒有班務系統的權限，請聯絡管理員在「使用者管理」裡指定班務身分。"
        : "你沒有道務系統的權限，請聯絡管理員在「使用者管理」裡指定道務身分。"
    );
    // 目前停留的那一邊如果也沒權限（例如剛被改掉身分），就換到有權限的那邊
    if (allowed(currentSystem)) return;
    system = want === "class" ? "dao" : "class";
    if (!allowed(system)) return;
    return showSystem(system);
  }
  currentSystem = want;
  const isClass = currentSystem === "class";
  daoView.classList.toggle("hidden", isClass);
  classView.classList.toggle("hidden", !isClass);
  systemDaoBtn.classList.toggle("is-on", !isClass);
  systemClassBtn.classList.toggle("is-on", isClass);
  appTitle.textContent = isClass ? "班務名單管理" : "成全名單管理";
  document.title = appTitle.textContent;
  // 沒授權的那一頁把分頁標成「未授權」，點了會說明原因
  applySystemTabs();
  // AI 成全助手看的是道務名單，班務系統就不出現
  chatFab.classList.toggle("hidden", isClass || !auth.currentUser);
  if (isClass) chatPanel.classList.add("hidden");
  // 切進班務時對一次姓名索引：道務那邊改過的性別／系級要跟上
  if (isClass && auth.currentUser) {
    loadRosterNames().then(() => refreshDaoNames());
  }
  try {
    localStorage.setItem(systemKey(), currentSystem);
  } catch {
    // 記不起來也不影響使用
  }
  window.scrollTo({ top: 0 });
}

function applySystemTabs() {
  const setTab = (btn, ok, label) => {
    btn.classList.toggle("is-locked", !ok);
    btn.textContent = ok ? label : `${label}（未授權）`;
    btn.title = ok ? "" : "這個帳號沒有這個系統的權限";
  };
  setTab(systemDaoBtn, myRank >= 1, "道務系統");
  setTab(systemClassBtn, myClassRank >= 1, "班務系統");
}

// 登入後自己有權限的那一邊；兩邊都有就用上次選的
function defaultSystem() {
  let saved = "dao";
  try {
    saved = localStorage.getItem(systemKey()) || "dao";
  } catch {
    // 讀不到就用預設
  }
  if (saved === "class" && myClassRank >= 1) return "class";
  if (saved === "dao" && myRank >= 1) return "dao";
  return myRank >= 1 ? "dao" : "class";
}

systemDaoBtn.addEventListener("click", () => showSystem("dao"));
systemClassBtn.addEventListener("click", () => showSystem("class"));

const entryModal = document.getElementById("entry-modal");
const entryForm = document.getElementById("entry-form");
const modalTitle = document.getElementById("modal-title");
const cancelBtn = document.getElementById("cancel-btn");
const deleteEntryBtn = document.getElementById("delete-entry-btn");

const fieldId = document.getElementById("entry-id");
const fieldScope = document.getElementById("field-scope");
const scopeHint = document.getElementById("scope-hint");
const fieldName = document.getElementById("field-name");
const fieldGender = document.getElementById("field-gender");
const fieldDepartment = document.getElementById("field-department");
// 怎麼聯絡到本人（IG、Line、電話…），跟「聯絡人」是兩回事——那是誰負責關心他
const fieldContactMethod = document.getElementById("field-contact-method");
// 名單編輯的標籤欄：圓角標籤 + 打字搜尋既有標籤
const fieldTags = createTagEditor(document.getElementById("field-tags"), {
  suggest: () => knownTags(),
  placeholder: "輸入標籤，例：需關心",
});
const fieldBackground = document.getElementById("field-background");
const fieldContact = document.getElementById("field-contact");
// 其他聯絡人：可以好幾位，用跟標籤同一個元件（圓角框 + 打字搜尋既有名字）
const fieldContacts = createTagEditor(document.getElementById("field-contacts"), {
  suggest: () => knownContacts(),
  placeholder: "再加一位聯絡人",
});
const fieldStatus = document.getElementById("field-status");
const fieldStrategy = document.getElementById("field-strategy");
const fieldMethod = document.getElementById("field-method");

// 活動紀錄對話框（每個人獨立管理）
const activityModal = document.getElementById("activity-modal");
const activityModalName = document.getElementById("activity-modal-name");
const activitiesList = document.getElementById("activities-list");
const activitiesEmptyHint = document.getElementById("activities-empty-hint");
const newActName = document.getElementById("new-act-name");
const newActDate = document.getElementById("new-act-date");
const newActReaction = document.getElementById("new-act-reaction");
const addActivityBtn = document.getElementById("add-activity-btn");
const activityCloseBtn = document.getElementById("activity-close-btn");

// 聯絡紀錄對話框（每個人獨立管理）
const talkModal = document.getElementById("talk-modal");
const talkModalName = document.getElementById("talk-modal-name");
const talksList = document.getElementById("talks-list");
const talksEmptyHint = document.getElementById("talks-empty-hint");
const newTalkDate = document.getElementById("new-talk-date");
const newTalkContent = document.getElementById("new-talk-content");
const addTalkBtn = document.getElementById("add-talk-btn");
const talkCloseBtn = document.getElementById("talk-close-btn");

// 活動管理對話框（月曆檢視）
const eventsModal = document.getElementById("events-modal");
const eventsManageBtn = document.getElementById("events-manage-btn");
const calendarEl = document.getElementById("calendar");
const calTitle = document.getElementById("cal-title");
const calPrevBtn = document.getElementById("cal-prev");
const calNextBtn = document.getElementById("cal-next");
const calTodayBtn = document.getElementById("cal-today");
const eventFormMode = document.getElementById("event-form-mode");
const newEventDate = document.getElementById("new-event-date");
const newEventEndDate = document.getElementById("new-event-end-date");
const eventMultiday = document.getElementById("event-multiday");
const newEventName = document.getElementById("new-event-name");
const newEventType = document.getElementById("new-event-type");
const addEventBtn = document.getElementById("add-event-btn");
const saveEventBtn = document.getElementById("save-event-btn");
const deleteEventBtn = document.getElementById("delete-event-btn");
const cancelEditBtn = document.getElementById("cancel-edit-btn");
const eventsCloseBtn = document.getElementById("events-close-x");

// 活動邀約名單
const inviteSection = document.getElementById("invite-section");
const inviteSummary = document.getElementById("invite-summary");
const inviteBoard = document.getElementById("invite-board");
const inviteSuggestions = document.getElementById("invite-suggestions");
const newInvitePerson = document.getElementById("new-invite-person");
const newInviteStatus = document.getElementById("new-invite-status");
const addInviteBtn = document.getElementById("add-invite-btn");
const walkInBtn = document.getElementById("walk-in-btn");
const aiInviteBtn = document.getElementById("ai-invite-btn");
const copyInviteBtn = document.getElementById("copy-invite-btn");
const inviteAiStatus = document.getElementById("invite-ai-status");
const inviteNoteEditor = document.getElementById("invite-note-editor");
const inviteNoteName = document.getElementById("invite-note-name");
const inviteNoteText = document.getElementById("invite-note-text");
const inviteNoteStatus = document.getElementById("invite-note-status");
const inviteNoteSave = document.getElementById("invite-note-save");
const inviteNoteCancel = document.getElementById("invite-note-cancel");

// AI 成全建議對話框
const aiModal = document.getElementById("ai-modal");
const aiModalName = document.getElementById("ai-modal-name");
const aiGuidance = document.getElementById("ai-guidance");
const aiGenerateBtn = document.getElementById("ai-generate-btn");
const aiLoading = document.getElementById("ai-loading");
const aiError = document.getElementById("ai-error");
const aiResult = document.getElementById("ai-result");
const aiResultStrategy = document.getElementById("ai-result-strategy");
const aiResultMethod = document.getElementById("ai-result-method");
const aiResultActivity = document.getElementById("ai-result-activity");
const aiApplyBtn = document.getElementById("ai-apply-btn");
const aiCloseBtn = document.getElementById("ai-close-btn");

// AI Agent 聊天室
const chatFab = document.getElementById("chat-fab");
const chatPanel = document.getElementById("chat-panel");
const chatMessages = document.getElementById("chat-messages");
const chatError = document.getElementById("chat-error");
const chatInput = document.getElementById("chat-input");
const chatSendBtn = document.getElementById("chat-send-btn");
const chatClearBtn = document.getElementById("chat-clear-btn");
const chatCloseBtn = document.getElementById("chat-close-btn");

// 名單分兩個集合：團隊名單大家共管，個人名單只有本人看得到。
// 兩邊各自訂閱後合併成 allEntries，每筆會帶 _scope / _col 以便寫回正確的集合。
let allEntries = [];
let teamEntries = [];
let myPersonalEntries = [];
let unsubscribeEntries = null;
let unsubscribePersonal = null;
let allEvents = [];
let unsubscribeEventsSub = null;
let teamName = "團隊";

// ---------- Auth ----------
onAuthStateChanged(auth, async (user) => {
  if (user) {
    updateUserLabel();
    // 先確認這支帳號屬於哪個道務單位；沒設定就不讓進去（資料路徑也組不出來）
    const ok = await loadMyUnit();
    if (!ok) {
      await signOut(auth);
      return;
    }
    loginView.classList.add("hidden");
    appView.classList.remove("hidden");
    chatFab.classList.remove("hidden");
    loadTagFilter(); // 這個帳號上次點亮／點暗了哪些標籤
    loadCardFields(); // 上次有沒有把策略／做法關掉
    loadSort(); // 上次選的排序方式
    showPage("roster");
    renderTagFilter();
    // 綁定「我是名單上的哪一位」不分系統：只有班務權限的人也要綁得起來，
    // 不然工具列上永遠只有一串 Email，別人也對不出他是誰。
    // 規則層本來就允許（memberLinks 只能寫自己那一份、rosterIndex 同單位都讀得到）。
    loadMyLink();
    // 沒有道務權限就不要去訂閱道務資料，不然只會拿到 permission-denied
    if (myRank >= 1) {
      subscribeEntries();
      subscribeEvents();
      loadChatHistory();
    }
    // 班務系統：自己的名單與課程，跟道務完全分開（沒權限就不訂閱）
    if (myClassRank >= 1) startClassroom(classroomContext);
    showSystem(defaultSystem());
    loadRosterNames();
  } else {
    appView.classList.add("hidden");
    loginView.classList.remove("hidden");
    chatFab.classList.add("hidden");
    chatPanel.classList.add("hidden");
    if (unsubscribeEntries) {
      unsubscribeEntries();
      unsubscribeEntries = null;
    }
    if (unsubscribePersonal) {
      unsubscribePersonal();
      unsubscribePersonal = null;
    }
    if (unsubscribeEventsSub) {
      unsubscribeEventsSub();
      unsubscribeEventsSub = null;
    }
    if (unsubscribeMembers) {
      unsubscribeMembers();
      unsubscribeMembers = null;
    }
    if (unsubscribeLinks) {
      unsubscribeLinks();
      unsubscribeLinks = null;
    }
    stopClassroom();
    unitLinks = [];
    myRank = 0;
    myClassRank = 0;
    viewRank = 1;
    membersBtn.classList.add("hidden");
    membersModal.classList.add("hidden");
    allEntries = [];
    teamEntries = [];
    myPersonalEntries = [];
    allEvents = [];
    chatHistory = [];
    showSystem("dao");
  }
});

// 班務模組要的東西：目前單位、道務名單的姓名（給「關聯道務名單」搜尋用）
const classroomContext = {
  unitId: () => myUnitId,
  daoNames: () => rosterNames,
  // 上課紀錄會影響道務卡片上的「距離上次互動」，班務那邊一有異動就重畫
  onLessonsChanged: () => {
    if (myRank >= 1) renderEntries();
  },
  // 班務的動作也記進同一份更新動態
  logUpdate: (kind, text, detail) => logClassUpdate(kind, text, detail),
};
initClassroom(classroomContext);

// ---------- 帳號歸屬的道務單位 ----------
// memberEmails/{gmail} 與 units/{unitId} 都只能由管理員在 Firebase Console 設定，
// 網頁只讀不寫。用 Gmail 當文件 ID，管理員不必先請對方登入一次來取得 UID。
async function loadMyUnit() {
  const email = auth.currentUser?.email;
  if (!auth.currentUser) return false;
  try {
    const memberSnap = email ? await getDoc(doc(db, "memberEmails", email)) : null;
    const unitId = memberSnap?.exists() ? memberSnap.data().unitId || null : null;
    if (!unitId) {
      loginError.textContent =
        "這個帳號還沒指派道務單位，請聯絡管理員在 Firebase 設定後再登入。";
      return false;
    }
    myUnitId = unitId;
    // 兩個系統各自授權：沒設定那一邊的身分就是「沒有權限」（0），進不去那個系統。
    // 點傳師與忠義字班講師（3、4）兩邊共通，任一邊有就兩邊都算。
    myRank = effectiveDaoRank(memberSnap.data());
    myClassRank = effectiveClassRank(memberSnap.data());
    viewRank = Math.max(myRank, 1);
    if (myRank < 1 && myClassRank < 1) {
      loginError.textContent =
        "這個帳號還沒被授權任何系統，請聯絡管理員在「使用者管理」裡指定道務或班務身分。";
      return false;
    }

    const unitSnap = await getDoc(doc(db, "units", myUnitId));
    myUnitName = (unitSnap.exists() ? unitSnap.data().name : "") || myUnitId;
    teamName = myUnitName;
  } catch (err) {
    loginError.textContent = "讀取帳號歸屬失敗：" + err.message;
    return false;
  }
  applyUnitName();
  applyMyRank();
  membersBtn.classList.toggle(
    "hidden",
    myRank < MANAGE_MEMBERS_RANK && myClassRank < MANAGE_MEMBERS_RANK
  );
  return true;
}

// 兩邊各自授權：沒寫那個欄位＝0＝沒有權限。
// 例外是點傳師與忠義字班講師（3、4），那兩階兩邊共通，任一邊有就兩邊都算。
function rawRank(memberData, field) {
  return typeof memberData?.[field] === "number" ? memberData[field] : 0;
}

function effectiveDaoRank(memberData = {}) {
  const dao = rawRank(memberData, "roleRank");
  const cls = rawRank(memberData, "classRank");
  return Math.max(dao, cls >= ENTRY_ROLE_RANK ? cls : 0);
}

function effectiveClassRank(memberData = {}) {
  const dao = rawRank(memberData, "roleRank");
  const cls = rawRank(memberData, "classRank");
  return Math.max(cls, dao >= ENTRY_ROLE_RANK ? dao : 0);
}

// 身分階梯：只看得到比「目前檢視身分」更低階的名單，所以同階彼此看不到
const ROLE_LABELS = ["非組員", "組員", "成全組長", "忠義字班講師", "點傳師"];
// 帳號的身分（0 代表沒有那個系統的權限，跟名單上的「非組員」不是同一回事）
const ACCOUNT_ROLE_LABELS = ["未授權", "組員", "成全組長", "忠義字班講師", "點傳師"];
// 班務系統的身分：點傳師與忠義字班講師兩邊共通，中間那一階換成「班務組長」，
// 所以「成全組長」不等於「班務組長」，兩邊分開設定。
const CLASS_ROLE_LABELS = ["未授權", "班務人員", "班務組長", "忠義字班講師", "點傳師"];
const RANK_CHOICES = [0, 1, 2, 3, 4];
const MANAGE_MEMBERS_RANK = 2; // 成全組長以上才能管理使用者（增減帳號、設定身分）
const ENTRY_ROLE_RANK = 3; // 名單本身的身分欄位仍然只有忠義字班講師以上改得動

// 可以把別人設到哪一階：組長只能設到自己這階以下，
// 忠義字班講師以上則可以一路指派到點傳師（講師要能請點傳師進來）。
// 兩個系統各看各的——成全組長給不了班務身分，班務組長也給不了道務身分，
// 這跟安全規則同一條線，才不會在畫面上選得到、送出卻被拒絕。
function maxAssignableRank() {
  if (myRank >= ENTRY_ROLE_RANK) return ROLE_LABELS.length - 1;
  // 班務組長在道務沒有身分，但仍給得了最基本的「組員」，才帶得動新人進道務系統
  return Math.max(myRank, myClassRank >= MANAGE_MEMBERS_RANK ? 1 : 0);
}

function maxAssignableClassRank() {
  return myClassRank >= ENTRY_ROLE_RANK ? CLASS_ROLE_LABELS.length - 1 : myClassRank;
}

function applyMyRank() {
  // 可以切換檢視身分的人（組長以上）才需要那個下拉選單
  viewRankSelect.innerHTML = "";
  for (let r = myRank; r >= 1; r -= 1) {
    const opt = document.createElement("option");
    opt.value = String(r);
    opt.textContent = `${ROLE_LABELS[r]}模式（看得到${ROLE_LABELS[r - 1]}${r > 1 ? "以下" : ""}）`;
    viewRankSelect.appendChild(opt);
  }
  viewRankSelect.value = String(viewRank);
  viewRankWrap.classList.toggle("hidden", myRank < 2);
  // 只有忠義字班講師以上能設定名單上的身分
  fieldRoleWrap.classList.toggle("hidden", myRank < ENTRY_ROLE_RANK);
  // 加使用者時也只能設到自己這一階以下（兩個系統各一個下拉）
  [newMemberRole, newMemberClassRole].forEach((sel) => {
    [...sel.options].forEach((opt) => {
      opt.hidden = Number(opt.value) > maxAssignableRank();
    });
    if (Number(sel.value) > maxAssignableRank()) sel.value = "0";
  });
}

// 換一個身分檢視：重新訂閱（查詢條件要跟安全規則一致）
viewRankSelect.addEventListener("change", () => {
  viewRank = Math.min(Number(viewRankSelect.value) || 1, myRank);
  if (unsubscribeEntries) {
    unsubscribeEntries();
    unsubscribeEntries = null;
  }
  teamEntries = [];
  // 舊模式選到的那群人在新模式下不一定存在，先清掉圖表篩選
  clearTrendFilter();
  subscribeEntries();
});

function applyUnitName() {
  unitNameLabel.textContent = myUnitName;
  unitNameLabel.classList.remove("hidden");
  filterScope.options[1].textContent = `${teamName}名單`;
  fieldScope.options[0].textContent = `${teamName}名單（同單位幹部都看得到）`;
}

// ---------- 帳號綁定到名單中的自己 ----------
async function loadMyLink() {
  const uid = auth.currentUser?.uid;
  const email = auth.currentUser?.email;
  if (!uid) return;

  // 兩個來源：自己綁的（memberLinks/{uid}）與組長以上幫你指定的（memberEmails/{gmail}.entryId）。
  // 誰比較新就聽誰的——這樣自己改得動，組長也改得動。
  let self = null;
  let assigned = null;
  try {
    const snap = await getDoc(unitDoc(LINKS_COLLECTION, uid));
    if (snap.exists() && snap.data().entryId) {
      self = { entryId: snap.data().entryId, at: snap.data().linkedAt?.toMillis?.() ?? 0 };
    }
  } catch (err) {
    console.error(err);
  }
  try {
    const snap = email ? await getDoc(doc(db, "memberEmails", email)) : null;
    if (snap?.exists() && snap.data().entryId) {
      assigned = {
        entryId: snap.data().entryId,
        at: snap.data().entryAssignedAt?.toMillis?.() ?? 0,
      };
    }
  } catch (err) {
    console.error(err);
  }
  const winner = !self ? assigned : !assigned ? self : assigned.at > self.at ? assigned : self;
  myEntryId = winner?.entryId || null;
  // 自己那一筆通常跟自己同階（看不到），名字得從索引拿
  if (myEntryId) {
    try {
      const snap = await getDoc(unitDoc(ROSTER_INDEX_COLLECTION, myEntryId));
      myEntryName = snap.exists() ? snap.data().name || "" : "";
    } catch {
      myEntryName = "";
    }
  } else {
    myEntryName = "";
  }
  refreshBindPrompt();
}

// 我自己在名單上的那一筆（同階看不到時會是 undefined，名字改用 myEntryName）
function myEntry() {
  return allEntries.find((en) => en.id === myEntryId);
}

// 我自己在名單上的名字（沒綁定就用 Email）
function myDisplayName() {
  return myEntry()?.name || myEntryName || auth.currentUser?.email || "";
}

// 綁定後工具列顯示「名字（gmail）」，讓人一眼看出自己是誰
function updateUserLabel() {
  const email = auth.currentUser?.email || "";
  const name = myEntry()?.name || myEntryName;
  currentUserLabel.textContent = name ? `${name}（${email}）` : email;
}

function refreshBindPrompt() {
  // 綁到的那一筆看不看得到都算綁好了（身分階梯本來就會擋住同階的人）。
  // 綁好之後按鈕不會消失，只是換個字，因為綁錯了要能改回來。
  const bound = !!myEntryId;
  bindMeBtn.classList.remove("hidden");
  bindMeBtn.textContent = bound ? "重新綁定" : "綁定我的資料";
  bindMeBtn.classList.toggle("is-bound", bound);
  updateUserLabel();
}

// 姓名索引：只有姓名與系級，同單位的人都讀得到，不受身分階梯限制。
// 兩個地方靠它：綁定時找自己那一筆、活動邀約時挑人。
let rosterNames = [];

// 團隊名單有異動就同步索引（只寫姓名、系級、身分，不含成全內容）。
// 寫不進去不該擋住存檔，但一定要講出來——不然使用者只會發現「綁定時找不到人」卻不知道為什麼。
async function writeRosterIndex(entryId, data) {
  try {
    const indexed = {
      name: data.name || "",
      department: data.department || "",
      gender: data.gender || "",
      roleRank: Number(data.roleRank) || 0,
    };
    await setDoc(unitDoc(ROSTER_INDEX_COLLECTION, entryId), indexed);
    // 本地那份也跟著更新，班務那邊才對得起來（它讀的是同一個陣列）
    const local = rosterNames.find((p) => p.id === entryId);
    if (local) Object.assign(local, indexed);
    else rosterNames.push({ id: entryId, ...indexed });
    // 性別與系級兩個系統共用：關聯到這一位的班務名單跟著改
    if (myClassRank >= 1) {
      syncProfileFromDao(entryId, { gender: indexed.gender, department: indexed.department });
    }
    return true;
  } catch (err) {
    console.error("寫入綁定索引失敗", err);
    if (err.code === "permission-denied") {
      alert(
        "名單已儲存，但綁定用的姓名索引寫不進去，這一位暫時無法被綁定。\n\n" +
          "多半是 Firestore 安全規則還沒更新到含 rosterIndex 那一段。請通知管理員發布最新的 firestore.rules，" +
          "再從後台執行一次補齊腳本（npm run backfill）。"
      );
    }
    return false;
  }
}

async function removeRosterIndex(entryId) {
  try {
    await deleteDoc(unitDoc(ROSTER_INDEX_COLLECTION, entryId));
  } catch (err) {
    console.error("刪除綁定索引失敗", err);
  }
}

async function loadRosterNames() {
  try {
    const snap = await getDocs(unitCol(ROSTER_INDEX_COLLECTION));
    rosterNames = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  } catch (err) {
    console.error("讀取姓名索引失敗", err);
    rosterNames = [];
  }
  // 索引還沒建立時，至少用自己看得到的名單頂著
  if (rosterNames.length === 0) {
    rosterNames = teamEntries.map((en) => ({
      id: en.id,
      name: en.name,
      department: en.department,
      gender: en.gender,
    }));
  }
  return rosterNames;
}

// 挑人用的候選清單：看得到的名單優先（有背景可搜），其餘用索引補上，
// 這樣活動邀約不會因為身分階梯而找不到人。
function invitableEntries() {
  const seen = new Set(allEntries.map((en) => en.id));
  return [
    ...allEntries,
    ...rosterNames.filter((r) => !seen.has(r.id)).map((r) => ({ ...r, _fromIndex: true })),
  ];
}

function renderBindResults() {
  const q = bindSearch.value.trim().toLowerCase();
  const matches = rosterNames
    .filter((en) => !q || (en.name || "").toLowerCase().includes(q))
    .slice(0, 10);
  bindResults.innerHTML = matches.length
    ? matches
        .map(
          (en) =>
            `<button type="button" class="bind-result" data-id="${en.id}" data-name="${escapeHtml(en.name || "")}">${escapeHtml(en.name)}${
              en.department ? `<span class="suggestion-meta">${escapeHtml(en.department)}</span>` : ""
            }</button>`
        )
        .join("")
    : `<p class="hint-text">${q ? `找不到「${escapeHtml(bindSearch.value.trim())}」` : "團隊名單目前是空的"}</p>`;
}

bindSearch.addEventListener("input", renderBindResults);

// 這個視窗兩用：綁自己（bindTargetEmail = null），或組長以上幫別的帳號綁
let bindTargetEmail = null;

bindResults.addEventListener("click", async (e) => {
  const btn = e.target.closest(".bind-result");
  if (!btn) return;
  const entryId = btn.dataset.id;
  const name = btn.dataset.name || "";

  // 幫別人綁：寫進他的 memberEmails，因為對方可能還沒登入過、沒有 uid 可用
  if (bindTargetEmail) {
    try {
      await setDoc(
        doc(db, "memberEmails", bindTargetEmail),
        {
          unitId: myUnitId,
          entryId,
          entryAssignedAt: serverTimestamp(),
          entryAssignedBy: auth.currentUser?.email || null,
        },
        { merge: true }
      );
      bindStatus.textContent = `已把 ${bindTargetEmail} 綁定為「${name}」。`;
    } catch (err) {
      bindStatus.textContent =
        err.code === "permission-denied" ? "沒有權限指派這個帳號的綁定。" : "綁定失敗：" + err.message;
    }
    return;
  }

  const uid = auth.currentUser?.uid;
  try {
    await setDoc(unitDoc(LINKS_COLLECTION, uid), {
      entryId,
      email: auth.currentUser?.email || null,
      linkedAt: serverTimestamp(),
    });
    myEntryId = entryId;
    // 綁到的那一筆自己不一定看得到（身分比自己高），所以名字用索引上的
    myEntryName = allEntries.find((en) => en.id === myEntryId)?.name || name;
    bindStatus.textContent = `已綁定為「${myEntryName}」。`;
    refreshBindPrompt();
    refreshBindCurrent();
    renderEntries();
  } catch (err) {
    bindStatus.textContent = "綁定失敗：" + err.message;
  }
});

// 組長以上幫某個帳號指定他是名單上的誰
function openBindForMember(email, currentEntryId) {
  bindTargetEmail = email;
  bindSearch.value = "";
  bindModalTitle.textContent = "指定綁定";
  bindStatus.textContent = currentEntryId
    ? `${email} 目前綁定：${entryName(currentEntryId) || currentEntryId}`
    : `${email} 還沒綁定。`;
  bindCurrent.classList.add("hidden");
  bindSelfHint.classList.add("hidden");
  bindMissingHint.classList.add("hidden"); // 幫別人綁時「找不到自己」這句話不適用
  bindResults.innerHTML = `<p class="hint-text">載入中...</p>`;
  // 這是從「使用者管理」疊上來的，要蓋在它上面
  bindModal.classList.add("is-stacked");
  bindModal.classList.remove("hidden");
  bindSearch.focus();
  loadRosterNames().then(renderBindResults);
}

// 綁錯了要能解除，重綁只要再選一次（memberLinks 一個帳號就一份，會直接覆蓋）
function refreshBindCurrent() {
  bindCurrent.classList.toggle("hidden", !myEntryId);
  bindCurrentName.textContent = myEntryId ? `目前綁定：${myEntryName || myEntryId}` : "";
}

bindUnbindBtn.addEventListener("click", async () => {
  const uid = auth.currentUser?.uid;
  if (!uid || !confirm("要解除目前的綁定嗎？解除後可以重新選一位。")) return;
  try {
    await deleteDoc(unitDoc(LINKS_COLLECTION, uid));
    myEntryId = null;
    myEntryName = "";
    bindStatus.textContent = "已解除綁定，請重新選一位。";
    refreshBindPrompt();
    refreshBindCurrent();
    renderEntries();
  } catch (err) {
    bindStatus.textContent = "解除失敗：" + err.message;
  }
});

bindMeBtn.addEventListener("click", () => {
  bindTargetEmail = null;
  bindModal.classList.remove("is-stacked");
  bindModalTitle.textContent = "綁定我的資料";
  bindSelfHint.classList.remove("hidden");
  bindMissingHint.classList.remove("hidden");
  // 沒有道務權限的人自己加不了名單（「＋ 新增名單」在道務系統裡），要請人幫忙
  bindMissingHint.textContent =
    myRank >= 1
      ? "找不到自己？請先關掉這個視窗，用「＋ 新增名單」把自己加進團隊名單，再回來綁定。"
      : "找不到自己？請道務系統的幹部把你加進團隊名單，再回來綁定。";
  bindSearch.value = "";
  bindStatus.textContent = "";
  bindResults.innerHTML = `<p class="hint-text">載入中...</p>`;
  refreshBindCurrent();
  bindModal.classList.remove("hidden");
  bindSearch.focus();
  loadRosterNames().then(renderBindResults);
});
bindCloseBtn.addEventListener("click", () => bindModal.classList.add("hidden"));
bindModal.addEventListener("click", (e) => {
  if (e.target === bindModal) bindModal.classList.add("hidden");
});

// ---------- 使用者管理（成全組長以上） ----------
// 可以增減 memberEmails 裡屬於自己單位的 Email、設定他們的身分。
// 安全規則擋著同一條線：身分只能設到自己這一階以下，也不能改自己的，
// 所以就算有人自己把按鈕叫出來也寫不進去。
let unsubscribeMembers = null;
let unsubscribeLinks = null;
let unitMembers = [];
let unitLinks = []; // memberLinks：使用者自己綁的那一份

// 新增帳號那一排的兩個下拉也只列自己給得了的身分，
// 不然選了點傳師卻被默默降成組員，看起來像沒生效
function fillNewMemberRoles() {
  const fill = (sel, labels, cap, preferred) => {
    sel.innerHTML = RANK_CHOICES.filter((r) => r <= cap)
      .map((r) => `<option value="${r}">${labels[r]}</option>`)
      .join("");
    sel.value = String(Math.min(preferred, cap));
    sel.disabled = cap < 1;
  };
  fill(newMemberRole, ACCOUNT_ROLE_LABELS.map((l) => `道務：${l}`), maxAssignableRank(), 1);
  fill(newMemberClassRole, CLASS_ROLE_LABELS.map((l) => `班務：${l}`), maxAssignableClassRank(), 0);
}

function openMembersModal() {
  membersUnitName.textContent = myUnitName;
  fillNewMemberRoles();
  membersStatus.textContent = "";
  newMemberEmail.value = "";
  memberSearch.value = "";
  membersModal.classList.remove("hidden");
  subscribeMembers();
}

function closeMembersModal() {
  membersModal.classList.add("hidden");
  if (unsubscribeMembers) {
    unsubscribeMembers();
    unsubscribeMembers = null;
  }
  if (unsubscribeLinks) {
    unsubscribeLinks();
    unsubscribeLinks = null;
  }
}

function subscribeMembers() {
  if (unsubscribeMembers) unsubscribeMembers();
  unsubscribeMembers = onSnapshot(
    query(collection(db, "memberEmails"), where("unitId", "==", myUnitId)),
    (snapshot) => {
      unitMembers = snapshot.docs.map((d) => ({ email: d.id, ...d.data() }));
      unitMembers.sort((a, b) => a.email.localeCompare(b.email));
      renderMembers();
    },
    (err) => {
      membersStatus.textContent = "讀取失敗：" + err.message;
    }
  );

  // 綁定有兩個來源：使用者自己綁的（memberLinks）與這裡指定的（memberEmails.entryId）。
  // 這份清單要兩邊都看，否則自己綁好的人在這裡會顯示成「還沒綁定」。
  if (unsubscribeLinks) unsubscribeLinks();
  unsubscribeLinks = onSnapshot(
    unitCol(LINKS_COLLECTION),
    (snapshot) => {
      unitLinks = snapshot.docs.map((d) => ({ uid: d.id, ...d.data() }));
      renderMembers();
    },
    (err) => {
      if (err.code !== "permission-denied") console.error(err);
    }
  );
}

// ---------- 更新動態視窗 ----------
// 只在視窗開著時訂閱，關掉就退訂——這份流水帳會一直長，不需要隨時掛著。
const UPDATES_LIMIT = 200;
const UPDATES_PER_RANK = 80; // 每一階最多讀這麼多，合起來再排序
let unitUpdates = [];
let updatesSystem = "dao"; // 這個視窗現在在看哪一個系統
let updatesReadNote = ""; // 這次讀取有哪一階被擋下來
let updatesWriteNote = ""; // 最近一次「動態記不進去」是什麼原因

// 道務：一階一階分開查（自己那階以及更低階——同階的彼此看得到），
// 因為規則是照路徑上的身分擋的。
// 分開查還有一個好處：每一條都是單一集合 + orderBy，用得到自動索引，不必建複合索引。
async function fetchDaoUpdates() {
  updatesReadNote = "";
  if (myRank < 1) return [];
  const ranks = [];
  for (let r = 0; r <= Math.min(4, myRank); r += 1) ranks.push(String(r));
  // 用 allSettled：某一階讀不到（例如安全規則還是舊版、還沒放行同階）時，
  // 只少那一階，其餘照常顯示——不該整份動態一起看不到，
  // 而且要講出來是哪一階、為什麼，不然只會覺得「最近的更新都不見了」。
  const results = await Promise.allSettled(
    ranks.map((r) =>
      getDocs(
        query(
          collection(db, "units", myUnitId, DAO_UPDATES_COLLECTION, r, "items"),
          orderBy("at", "desc"),
          limit(UPDATES_PER_RANK)
        )
      )
    )
  );
  const denied = ranks.filter((_, i) => results[i].status === "rejected");
  if (denied.length) {
    const reason = results.find((x) => x.status === "rejected")?.reason;
    console.error("讀取更新動態失敗", reason);
    updatesReadNote =
      reason?.code === "permission-denied"
        ? `${denied.map((r) => ROLE_LABELS[Number(r)] || r).join("、")}這幾階的動態讀不到（權限不足）。` +
          "多半是安全規則還沒重新發布——請把 firestore.rules 貼到 Firebase Console 的「規則」再按發布。"
        : `有 ${denied.length} 階的動態讀取失敗：${reason?.message || reason}`;
  }
  return results.flatMap((x) =>
    x.status === "fulfilled" ? x.value.docs.map((d) => ({ id: d.id, ...d.data() })) : []
  );
}

async function fetchClassUpdates() {
  const snap = await getDocs(
    query(unitCol(CLASS_UPDATES_COLLECTION), orderBy("at", "desc"), limit(UPDATES_LIMIT))
  );
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

async function openUpdatesModal(system) {
  updatesSystem = system;
  updatesModal.classList.remove("hidden");
  updatesTitle.textContent = system === "class" ? "更新動態 - 班務系統" : "更新動態 - 道務系統";
  updatesHint.textContent =
    system === "class"
      ? "班務系統的動態：誰改了名單、記了上課紀錄、登錄或匯入課程。有班務權限的人都看得到；點「詳細內容」看當時填了什麼。"
      : "道務系統的動態：同階與更低階的人的更新都看得到（更高階的不會出現），自己被更新的那幾筆則不會列出來。點「詳細內容」看當時打了什麼字。";
  updatesFilterKind.innerHTML =
    `<option value="">所有類型</option>` +
    SYSTEM_KINDS[system].map((k) => `<option value="${k}">${UPDATE_KINDS[k]}</option>`).join("");
  updatesList.innerHTML = `<p class="hint-text">載入中...</p>`;
  try {
    unitUpdates = system === "class" ? await fetchClassUpdates() : await fetchDaoUpdates();
    // 幾條查詢合起來，照時間重新排一次
    unitUpdates.sort((a, b) => (b.at?.toMillis?.() ?? 0) - (a.at?.toMillis?.() ?? 0));
    unitUpdates = unitUpdates.slice(0, UPDATES_LIMIT);
    renderUpdates();
  } catch (err) {
    console.error("讀取更新動態失敗", err);
    updatesList.innerHTML = `<p class="hint-text">讀取失敗：${escapeHtml(err.message)}</p>`;
  }
  renderUpdatesWarning();
}

// 讀不到或寫不進去都要講出來。這份流水帳出問題時最麻煩的就是「沒有畫面」——
// 沒有人知道是沒有人做事，還是記不進去、讀不到。
function renderUpdatesWarning() {
  const parts = [updatesReadNote];
  if (updatesWriteNote) {
    parts.push(`最近有更新沒能記進這份動態：${updatesWriteNote}`);
  }
  const text = parts.filter(Boolean).join("\n");
  updatesWarn.textContent = text;
  updatesWarn.classList.toggle("hidden", !text);
}

function closeUpdatesModal() {
  updatesModal.classList.add("hidden");
  unitUpdates = [];
}

// 「更新者」的選項照更新次數排，常在動的人排前面
function renderUpdateWhoOptions() {
  const counts = new Map();
  unitUpdates.forEach((u) => {
    const who = u.byName || u.by || "";
    if (who) counts.set(who, (counts.get(who) || 0) + 1);
  });
  const keep = updatesFilterWho.value;
  const list = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  updatesFilterWho.innerHTML =
    `<option value="">所有人</option>` +
    list
      .map(([who, n]) => `<option value="${escapeHtml(who)}">${escapeHtml(who)}（${n}）</option>`)
      .join("");
  updatesFilterWho.value = list.some(([who]) => who === keep) ? keep : "";
}

function updateTimeText(at) {
  const ms = at?.toMillis?.();
  if (!ms) return "剛剛"; // serverTimestamp 還沒回填的那一瞬間
  const d = new Date(ms);
  const days = daysSince(ymd(d));
  const time = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  if (days === 0) return `今天 ${time}`;
  if (days === 1) return `昨天 ${time}`;
  return `${ymd(d)} ${time}`;
}

function renderUpdates() {
  renderUpdateWhoOptions();
  const who = updatesFilterWho.value;
  const kind = updatesFilterKind.value;
  const rows = unitUpdates.filter(
    (u) =>
      // 自己被更新的那幾筆不列出來——同階的動態現在讀得到，自己也在那一階裡。
      !(u.targetId && u.targetId === myEntryId) &&
      (!who || (u.byName || u.by) === who) &&
      (!kind || u.kind === kind)
  );
  updatesCount.textContent = unitUpdates.length
    ? `${rows.length} / ${unitUpdates.length} 筆`
    : "";
  updatesList.innerHTML = rows.length
    ? rows
        .map(
          (u) => `
        <div class="update-item">
          <div class="update-head">
            <span class="update-who">${escapeHtml(u.byName || u.by || "（不明）")}</span>
            <span class="update-kind">${escapeHtml(UPDATE_KINDS[u.kind] || "其他")}</span>
            <span class="update-time">${escapeHtml(updateTimeText(u.at))}</span>
          </div>
          <div class="update-text">${escapeHtml(u.text || "")}</div>
          ${
            u.detail
              ? `<details class="update-detail">
                   <summary>詳細內容</summary>
                   <div class="update-detail-body">${escapeHtml(u.detail)}</div>
                 </details>`
              : ""
          }
        </div>`
        )
        .join("")
    : `<p class="hint-text">${
        unitUpdates.length ? "沒有符合條件的更新。" : "還沒有任何更新紀錄。"
      }</p>`;
}

// 兩個系統各看各的：從哪一邊的工具列打開，就看哪一邊的動態
updatesBtn.addEventListener("click", () => openUpdatesModal("dao"));
document
  .getElementById("class-updates-btn")
  .addEventListener("click", () => openUpdatesModal("class"));
updatesCloseBtn.addEventListener("click", closeUpdatesModal);
updatesModal.addEventListener("click", (e) => {
  if (e.target === updatesModal) closeUpdatesModal();
});
updatesFilterWho.addEventListener("change", renderUpdates);
updatesFilterKind.addEventListener("change", renderUpdates);

// 一個帳號實際綁到哪一筆：自己綁的與被指定的，以比較新的為準（跟登入時的判斷同一套）
function effectiveEntryId(member) {
  const link = unitLinks.find(
    (l) => (l.email || "").toLowerCase() === (member.email || "").toLowerCase()
  );
  const self = link?.entryId
    ? { entryId: link.entryId, at: link.linkedAt?.toMillis?.() ?? 0 }
    : null;
  const assigned = member.entryId
    ? { entryId: member.entryId, at: member.entryAssignedAt?.toMillis?.() ?? 0 }
    : null;
  if (!self) return assigned?.entryId || "";
  if (!assigned) return self.entryId;
  return assigned.at > self.at ? assigned.entryId : self.entryId;
}

// 頭像顏色：同一個 Email 永遠同一色，一眼分得出誰是誰
const MEMBER_COLORS = ["#2f6fed", "#7b5cd6", "#0f9b8e", "#d97706", "#c2417a", "#4f7a2b"];
function memberColor(email) {
  let h = 0;
  for (const ch of email) h = (h * 31 + ch.charCodeAt(0)) % 997;
  return MEMBER_COLORS[h % MEMBER_COLORS.length];
}

function roleSelect(cls, email, labels, current, prefix, cap) {
  // 設得動的那幾階正常列出；對方目前的身分若比我能設的還高，就多列一個
  // 不能選的選項（顯示得出他現在是誰，但改不動——規則層也是這樣擋）
  const options = RANK_CHOICES.filter((r) => r <= cap).map(
    (r) => `<option value="${r}" ${r === current ? "selected" : ""}>${labels[r]}</option>`
  );
  if (current > cap) {
    options.push(`<option value="${current}" selected disabled>${labels[current]}</option>`);
  }
  return `<select class="${cls}" data-email="${escapeHtml(email)}" aria-label="${prefix}身分" ${cap < 1 ? "disabled" : ""}>
      ${options.join("")}
    </select>`;
}

function renderMembers() {
  const me = (auth.currentUser?.email || "").toLowerCase();
  const q = memberSearch.value.trim().toLowerCase();
  const rows = unitMembers.filter((m) => {
    if (!q) return true;
    const bound = entryName(effectiveEntryId(m)) || "";
    return `${m.email} ${bound}`.toLowerCase().includes(q);
  });
  membersCount.textContent = unitMembers.length
    ? `${rows.length} / ${unitMembers.length} 人`
    : "";
  if (unitMembers.length === 0) {
    membersList.innerHTML = `<p class="hint-text">目前沒有任何使用者。</p>`;
    return;
  }
  if (rows.length === 0) {
    membersList.innerHTML = `<p class="hint-text">沒有符合「${escapeHtml(memberSearch.value.trim())}」的帳號。</p>`;
    return;
  }
  membersList.innerHTML = rows
    .map((m) => {
      const isMe = m.email.toLowerCase() === me;
      // 兩個系統各自授權：沒設定就是「未授權」，那邊進不去
      const rank = effectiveDaoRank(m);
      const classRank = effectiveClassRank(m);
      // 幫他指定「他是名單上的誰」——對方沒登入過也設得起來（寫在他的 memberEmails 上）。
      // 顯示的是實際生效的那一筆，所以他自己綁的也看得到。
      const entryId = effectiveEntryId(m);
      const bound = entryId ? entryName(entryId) || "（找不到那一筆）" : "";
      // 身分只能設到自己這一階以下，也不能改自己的（規則也擋著）
      const daoField = isMe
        ? `<span class="role-chip ${rank ? "" : "is-off"}">${ACCOUNT_ROLE_LABELS[rank]}</span>`
        : roleSelect("member-role", m.email, ACCOUNT_ROLE_LABELS, rank, "道務", maxAssignableRank());
      // 講師以上兩邊共通，那兩階由道務身分帶過來、這裡不重複設定
      const sharedRank = classRank >= ENTRY_ROLE_RANK && rank >= ENTRY_ROLE_RANK;
      const classField =
        isMe || sharedRank
          ? `<span class="role-chip ${classRank ? "" : "is-off"}">${CLASS_ROLE_LABELS[classRank]}</span>`
          : roleSelect("member-class-role", m.email, CLASS_ROLE_LABELS, classRank, "班務", maxAssignableClassRank());
      const avatar = (bound || m.email).trim().charAt(0).toUpperCase();
      return `
        <div class="member-card${isMe ? " is-me" : ""}">
          <div class="member-card-top">
            <span class="member-avatar" style="background:${memberColor(m.email)}">${escapeHtml(avatar)}</span>
            <div class="member-id">
              <div class="member-email">${escapeHtml(m.email)}${isMe ? '<span class="member-self">你</span>' : ""}</div>
              <div class="member-bound ${bound ? "" : "is-unbound"}">
                ${bound ? `名單：${escapeHtml(bound)}` : "尚未綁定名單"}
              </div>
            </div>
            ${
              isMe
                ? `<span class="member-note">不能移除自己</span>`
                : `<button type="button" class="member-remove" title="移除這個帳號"
                     aria-label="移除 ${escapeHtml(m.email)}" data-email="${escapeHtml(m.email)}">✕</button>`
            }
          </div>
          <div class="member-fields">
            <label class="member-field"><span class="member-field-label">道務</span>${daoField}</label>
            <label class="member-field"><span class="member-field-label">班務</span>${classField}</label>
            <button type="button" class="btn-secondary btn-small member-bind"
              data-email="${escapeHtml(m.email)}" data-entry="${escapeHtml(entryId)}">
              ${bound ? "重新綁定" : "指定綁定"}
            </button>
          </div>
        </div>`;
    })
    .join("");
}

// 改某支帳號的身分（決定他登入後看得到哪一階以下的名單）
async function setMemberRole(email, rank) {
  membersStatus.textContent = "";
  try {
    await setDoc(
      doc(db, "memberEmails", email),
      { unitId: myUnitId, roleRank: rank },
      { merge: true }
    );
    membersStatus.textContent = `已把 ${email} 的道務身分設為「${ACCOUNT_ROLE_LABELS[rank]}」。`;
  } catch (err) {
    membersStatus.textContent =
      err.code === "permission-denied"
        ? "沒有權限設定這個身分（只能設到自己這一階以下，也不能改自己的）。"
        : "設定失敗：" + err.message;
    renderMembers();
  }
}

// 班務身分：跟道務分開存，所以成全組長不會自動變成班務組長
async function setMemberClassRole(email, rank) {
  membersStatus.textContent = "";
  try {
    await setDoc(
      doc(db, "memberEmails", email),
      { unitId: myUnitId, classRank: rank },
      { merge: true }
    );
    membersStatus.textContent = `已把 ${email} 的班務身分設為「${CLASS_ROLE_LABELS[rank]}」。`;
  } catch (err) {
    membersStatus.textContent =
      err.code === "permission-denied"
        ? "沒有權限設定這個班務身分（只能設到自己這一階以下，也不能改自己的）。"
        : "設定失敗：" + err.message;
    renderMembers();
  }
}

async function addMember() {
  const email = newMemberEmail.value.trim().toLowerCase();
  if (!email) return;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    membersStatus.textContent = "請填寫完整的 Email。";
    return;
  }
  if (unitMembers.some((m) => m.email.toLowerCase() === email)) {
    membersStatus.textContent = "這個 Email 已經在名單裡了。";
    return;
  }
  addMemberBtn.disabled = true;
  try {
    // 兩個系統各自受自己那一階的限制（規則層也是這樣擋）
    const rank = Math.min(Number(newMemberRole.value) || 0, maxAssignableRank());
    const classRank = Math.min(Number(newMemberClassRole.value) || 0, maxAssignableClassRank());
    if (rank < 1 && classRank < 1) {
      membersStatus.textContent =
        "至少要給他一個系統的權限（道務或班務），否則他登入不了。你只給得了自己有的那一邊。";
      return;
    }
    await setDoc(doc(db, "memberEmails", email), {
      unitId: myUnitId,
      roleRank: rank,
      classRank,
      addedBy: auth.currentUser?.email || null,
      addedAt: serverTimestamp(),
    });
    newMemberEmail.value = "";
    membersStatus.textContent = `已加入 ${email}（道務：${ACCOUNT_ROLE_LABELS[rank]}／班務：${CLASS_ROLE_LABELS[classRank]}），他用這個 Google 帳號登入就進得來。`;
  } catch (err) {
    membersStatus.textContent =
      err.code === "permission-denied"
        ? "沒有權限。可能這個 Email 已經屬於別的道務單位。"
        : "加入失敗：" + err.message;
  } finally {
    addMemberBtn.disabled = false;
  }
}

membersBtn.addEventListener("click", openMembersModal);
membersCloseBtn.addEventListener("click", closeMembersModal);
membersModal.addEventListener("click", (e) => {
  if (e.target === membersModal) closeMembersModal();
});
addMemberBtn.addEventListener("click", addMember);
newMemberEmail.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    addMember();
  }
});

membersList.addEventListener("click", async (e) => {
  // 指定綁定：借用綁定視窗，但這次是幫別人設
  const bindBtn = e.target.closest(".member-bind");
  if (bindBtn) {
    openBindForMember(bindBtn.dataset.email, bindBtn.dataset.entry || null);
    return;
  }

  const btn = e.target.closest(".member-remove");
  if (!btn) return;
  const email = btn.dataset.email;
  const member = unitMembers.find((m) => m.email === email);
  const roles = `道務：${ACCOUNT_ROLE_LABELS[effectiveDaoRank(member)]}／班務：${CLASS_ROLE_LABELS[effectiveClassRank(member)]}`;
  if (
    !confirm(
      `確定要把「${email}」（${roles}）移出「${myUnitName}」嗎？\n\n` +
        "他下次登入就進不來了。\n" +
        "已建立的名單資料不受影響；之後要恢復，把同一個 Gmail 再加回來即可。"
    )
  ) {
    return;
  }
  btn.disabled = true;
  try {
    await deleteDoc(doc(db, "memberEmails", email));
    membersStatus.textContent = `已移除 ${email}。`;
  } catch (err) {
    membersStatus.textContent = "移除失敗：" + err.message;
    btn.disabled = false;
  }
});

// 兩邊都設成未授權＝這個帳號完全登不進來，先問一次
function confirmLockout(email, daoRank, classRank) {
  if (daoRank >= 1 || classRank >= 1) return true;
  return confirm(
    `這樣「${email}」道務與班務都會是未授權，他下次登入會被擋在門外。\n\n確定要這樣設定嗎？`
  );
}

membersList.addEventListener("change", (e) => {
  // 0＝未授權也是一個有效選項，所以不能用 `|| 1` 當預設
  const classSel = e.target.closest("select.member-class-role");
  if (classSel) {
    const rank = Number(classSel.value) || 0;
    const member = unitMembers.find((m) => m.email === classSel.dataset.email);
    if (!confirmLockout(classSel.dataset.email, effectiveDaoRank(member), rank)) {
      renderMembers();
      return;
    }
    setMemberClassRole(classSel.dataset.email, rank);
    return;
  }
  const sel = e.target.closest("select.member-role");
  if (!sel) return;
  const rank = Number(sel.value) || 0;
  const member = unitMembers.find((m) => m.email === sel.dataset.email);
  if (!confirmLockout(sel.dataset.email, rank, effectiveClassRank(member))) {
    renderMembers();
    return;
  }
  setMemberRole(sel.dataset.email, rank);
});

memberSearch.addEventListener("input", renderMembers);

const googleProvider = new GoogleAuthProvider();

googleLoginBtn.addEventListener("click", async () => {
  loginError.textContent = "";
  try {
    await signInWithPopup(auth, googleProvider);
  } catch (err) {
    if (err.code === "auth/popup-closed-by-user") return;
    if (err.code === "permission-denied") {
      loginError.textContent = "此 Google 帳號沒有存取權限，請聯絡管理員。";
    } else {
      loginError.textContent = "登入失敗：" + err.message;
    }
  }
});

logoutBtn.addEventListener("click", () => signOut(auth));

// ---------- Firestore subscription ----------
// 合併團隊與個人名單。預設依建立時間新到舊；手動排序過（有 order 欄位）就依 order。
function mergeEntries() {
  allEntries = [...teamEntries, ...myPersonalEntries].sort((a, b) => {
    const ao = a.order;
    const bo = b.order;
    if (ao != null && bo != null) return ao - bo;
    if (ao != null) return -1;
    if (bo != null) return 1;
    return (b.createdAt?.toMillis?.() ?? 0) - (a.createdAt?.toMillis?.() ?? 0);
  });
  renderContactFilter(); // 聯絡人選項跟著名單走（要在 renderEntries 之前，篩選才吃得到）
  renderEntries();
  refreshOpenActivityModal();
  refreshOpenTalkModal();
  refreshBindPrompt();
  renderTagFilter(); // 新標籤要出現在篩選清單，按鈕上的隱藏數也要跟著更新
  renderStrategyPage(); // 成全策略頁開著的話，左邊那欄跟著換
  if (heatModalEntryId) renderHeatModal();
  // 換檢視身分（或任何名單異動）之後，趨勢圖要跟著換成新的那批人
  if (pageMode === "trend") {
    renderTrendCharts();
    if (personTrendEntryId) {
      if (allEntries.some((en) => en.id === personTrendEntryId)) renderPersonTrend();
      else trendPersonPanel.classList.add("hidden"); // 這個人在新模式下看不到了
    }
  }
}

function subscribeEntries() {
  // 團隊名單：同單位，且只看得到比目前檢視身分更低階的人。
  // 查詢條件必須跟安全規則一致，否則整批查詢會被拒絕。
  unsubscribeEntries = onSnapshot(
    query(unitCol(ENTRIES_COLLECTION), where("roleRank", "<", viewRank)),
    (snapshot) => {
      teamEntries = snapshot.docs.map((d) => ({
        id: d.id,
        _scope: "team",
        _col: ENTRIES_COLLECTION,
        ...d.data(),
      }));
      mergeEntries();
    },
    (err) => {
      // 通常是這個 Google 帳號還沒被指派道務單位，被 Firestore 規則擋下
      if (err.code === "permission-denied") {
        loginError.textContent =
          "此 Google 帳號沒有存取權限，請聯絡管理員在 Firebase 設定你所屬的道務單位。";
        signOut(auth);
      } else {
        console.error(err);
      }
    }
  );

  // 個人名單：只查自己的（規則也只允許讀自己的，查詢條件必須一致才不會被整批拒絕）
  const uid = auth.currentUser?.uid;
  if (!uid) return;
  unsubscribePersonal = onSnapshot(
    query(unitCol(PERSONAL_COLLECTION), where("ownerUid", "==", uid)),
    (snapshot) => {
      myPersonalEntries = snapshot.docs.map((d) => ({
        id: d.id,
        _scope: "personal",
        _col: PERSONAL_COLLECTION,
        ...d.data(),
      }));
      mergeEntries();
    },
    (err) => {
      if (err.code !== "permission-denied") console.error(err);
    }
  );
}

// 找出某筆名單該寫回哪個集合（團隊 / 個人）
function entryRef(entryOrId) {
  const entry =
    typeof entryOrId === "string" ? allEntries.find((e) => e.id === entryOrId) : entryOrId;
  if (!entry) return null;
  return unitDoc(entry._col || ENTRIES_COLLECTION, entry.id);
}

function subscribeEvents() {
  const q = query(unitCol(EVENTS_COLLECTION), orderBy("date"));
  unsubscribeEventsSub = onSnapshot(
    q,
    (snapshot) => {
      allEvents = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }));
      renderCalendar();
      refreshOpenInviteList();
      renderUpcomingNotice();
      renderReportNotice();
      // 別人也在回報同一場：開著的回報視窗跟著更新
      if (reportingEventId) renderReportModal();
      renderEntries(); // 參與度會用到活動資料
      renderStrategyPage(); // 上面那排「接下來的活動」
    },
    (err) => {
      if (err.code !== "permission-denied") console.error(err);
    }
  );
}

// 今天（含）以後的活動，依日期排序（date 為 YYYY-MM-DD，字串比較即可）
function upcomingEvents() {
  const today = new Date().toISOString().slice(0, 10);
  return allEvents.filter((ev) => (ev.endDate || ev.date || "") >= today);
}

// ---------- 近兩週活動提醒 ----------
const NOTICE_DAYS = 14;

function renderUpcomingNotice() {
  if (localStorage.getItem(NOTICE_DISMISS_KEY) === ymd(new Date())) {
    upcomingNotice.classList.add("hidden");
    return;
  }

  const soon = allEvents
    .filter((ev) => {
      const d = daysSince(ev.date);
      if (d === null) return false;
      if (d <= 0) return -d <= NOTICE_DAYS; // 今天到 14 天後
      // 已經開始的多日活動，只要還沒過完就繼續列著（今天就結束的也算）
      const end = daysSince(eventEndDate(ev));
      return end !== null && end <= 0;
    })
    .sort((a, b) => (a.date || "").localeCompare(b.date || ""));

  if (soon.length === 0) {
    upcomingNotice.classList.add("hidden");
    return;
  }

  noticeList.innerHTML = soon
    .map((ev) => {
      const left = -daysSince(ev.date);
      const running = left < 0; // 多日活動已經開始了
      const when = running ? "進行中" : left === 0 ? "今天" : left === 1 ? "明天" : `${left} 天後`;
      const invites = ev.invites || [];
      const ok = invites.filter((i) => i.status === "已回覆可以").length;
      const pending = invites.filter(
        (i) => i.status === "預定邀約" || i.status === "已邀約待回覆" || i.status === "回覆不確定"
      ).length;
      const summary = invites.length
        ? `已邀約 ${invites.length} 人（${ok} 人可以${pending ? `、${pending} 人待確認` : ""}）`
        : "尚未邀約任何人";
      // 今天辦的（或已經開始的多日）活動：辦完當下就想回報，不用等到明天提醒才進得去
      const today = left <= 0;
      const reported = !!ev.attendanceReported;
      return `
        <div class="notice-item">
          <div class="notice-item-info">
            <span class="notice-when">${when}</span>
            <span class="notice-name">${escapeHtml(ev.name)}</span>
            <span class="notice-type">${escapeHtml(ev.type || "")}</span>
            <span class="notice-summary${invites.length ? "" : " notice-warn"}">${summary}</span>
            ${reported ? `<span class="notice-done">已回報</span>` : ""}
          </div>
          <div class="notice-item-actions">
            <button type="button" class="btn-secondary btn-small" data-notice-event="${ev.id}">安排邀約</button>
            ${
              today && !reported
                ? `<button type="button" class="btn-primary btn-small" data-notice-report="${ev.id}">提早回報</button>`
                : ""
            }
          </div>
        </div>`;
    })
    .join("");
  upcomingNotice.classList.remove("hidden");
}

// 點「提早回報」：活動今天辦完就直接回報，不必等隔天的提醒
noticeList.addEventListener("click", (e) => {
  const reportBtn = e.target.closest("[data-notice-report]");
  if (reportBtn) {
    openReportModal(reportBtn.dataset.noticeReport);
    return;
  }
  // 點「安排邀約」：直接開活動管理並進入該活動的編輯（下面就是邀約看板與 AI 建議邀約）
  const btn = e.target.closest("[data-notice-event]");
  if (!btn) return;
  const ev = allEvents.find((x) => x.id === btn.dataset.noticeEvent);
  if (!ev) return;
  resetEventForm();
  calCursor = firstOfMonth(new Date(ev.date + "T00:00:00"));
  renderCalendar();
  eventsModal.classList.remove("hidden");
  startEditEvent(ev);
});

noticeDismissBtn.addEventListener("click", () => {
  localStorage.setItem(NOTICE_DISMISS_KEY, ymd(new Date()));
  upcomingNotice.classList.add("hidden");
});

// ---------- 活動結束後回報參與狀況 ----------
// 活動辦完了但沒人回報誰有來，參與度就永遠是舊的，所以結束後主動提醒。
const REPORT_WINDOW_DAYS = 60; // 結束後 60 天內都還會提醒

function eventEndDate(ev) {
  return ev.endDate || ev.date;
}

// 這場活動涵蓋的日期區間（單日活動的 start 與 end 一樣）
function eventSpan(ev) {
  const start = ev?.date || "";
  return { start, end: eventEndDate(ev) || start };
}

// ===== 同名活動怎麼分辨 =====
// 共修、獻供、讀書會這種每個月都辦，名稱一模一樣，光靠名稱會把每一場的
// 回應、紀錄全部混在一起，所以一律再用日期分。

function sameNameEvents(name) {
  const key = (name || "").trim();
  return key ? allEvents.filter((e) => (e.name || "").trim() === key) : [];
}

function dayDiff(a, b) {
  const x = new Date(a + "T00:00:00");
  const y = new Date(b + "T00:00:00");
  if (Number.isNaN(x.getTime()) || Number.isNaN(y.getTime())) return null;
  return Math.round((x - y) / 86400000);
}

// 這個日期離這場活動幾天（落在活動期間內就是 0）
function daysFromEvent(dateStr, ev) {
  const { start, end } = eventSpan(ev);
  if (!dateStr || !start) return null;
  if (dateStr >= start && dateStr <= end) return 0;
  return dateStr < start ? dayDiff(start, dateStr) : dayDiff(dateStr, end);
}

// 同名的好幾場裡，這個日期算不算「這一場」的——離哪一場最近就算哪一場。
// 平手時固定歸給其中一場（比 id），不然兩場都會列出同一筆。
function nearestSameNameEvent(dateStr, ev) {
  const peers = sameNameEvents(ev?.name);
  if (peers.length <= 1) return true;
  const mine = daysFromEvent(dateStr, ev);
  if (mine === null) return false; // 沒有日期就分不出是哪一場，寧可不列
  return !peers.some((other) => {
    if (other.id === ev.id) return false;
    const d = daysFromEvent(dateStr, other);
    return d !== null && (d < mine || (d === mine && other.id < ev.id));
  });
}

// 新寫的邀約聯絡紀錄會在活動名稱後面標上日期（已回覆可以「共修」（10/8）），
// 同名的好幾場才分得開。
function eventDateTag(ev) {
  const parts = (ev?.date || "").split("-");
  return parts.length === 3 ? `（${Number(parts[1])}/${Number(parts[2])}）` : "";
}

function isInviteTalk(content) {
  return typeof content === "string" && INVITE_STATUSES.some((st) => content.startsWith(st));
}

// 這筆邀約紀錄跟這場活動的關係：
//   "this"＝就是這一場（標的日期對得上，或同名本來就只有一場）
//   "other"＝標的是同名的另一場
//   "untagged"＝舊紀錄沒標日期，光看內容分不出是哪一場
//   "no"＝根本沒講到這場活動
function inviteTalkRelation(content, ev) {
  if (!isInviteTalk(content)) return "no";
  const marker = `「${(ev?.name || "未命名活動").trim()}」`;
  const at = content.indexOf(marker);
  if (at < 0) return "no";
  const rest = content.slice(at + marker.length);
  if (!rest.startsWith("（")) {
    return sameNameEvents(ev?.name).length <= 1 ? "this" : "untagged";
  }
  const tag = eventDateTag(ev);
  return tag && rest.startsWith(tag) ? "this" : "other";
}

// 去重用的嚴格判斷：只有確定是這一場才算
function isInviteTalkOf(content, ev) {
  return inviteTalkRelation(content, ev) === "this";
}

// 要回報的是「回覆可以參加」的那幾位——會不會來本來就只有他們需要確認。
// 忠義字班講師以上（含點傳師）不用回報：活動紀錄是給成全對象用的，
// 講師本來就是辦活動的人，把他們列進來只會讓提醒永遠關不掉。
function reportTargets(ev) {
  return (ev.invites || [])
    .filter((i) => i.status === "已回覆可以")
    .map((i) => i.entryId)
    .filter((id) => entryRank(id) < ENTRY_ROLE_RANK);
}

// 一個一個回報，全部回報完（或有人按了「回報完成」）才算結束
function reportDone(ev, entryId) {
  return !!(ev.reports || {})[entryId];
}
function reportProgress(ev) {
  const targets = reportTargets(ev);
  const done = targets.filter((id) => reportDone(ev, id)).length;
  return { total: targets.length, done, left: targets.length - done };
}

function eventsNeedingReport() {
  return allEvents
    .filter((ev) => {
      if (ev.attendanceReported) return false;
      const d = daysSince(eventEndDate(ev));
      return d !== null && d > 0 && d <= REPORT_WINDOW_DAYS; // 已經結束、還在提醒範圍內
    })
    .sort((a, b) => (eventEndDate(b) || "").localeCompare(eventEndDate(a) || ""));
}

function renderReportNotice() {
  const pending = eventsNeedingReport();
  if (pending.length === 0) {
    reportNotice.classList.add("hidden");
    return;
  }
  reportNoticeList.innerHTML = pending
    .map((ev) => {
      const days = daysSince(eventEndDate(ev));
      const when = days === 1 ? "昨天" : `${days} 天前`;
      const { total, done, left } = reportProgress(ev);
      // 還有人沒回報就一直提醒，並且講清楚還剩幾位
      // （人數是「要回報的」，不含講師以上與沒回覆可以的人）
      const summary = total
        ? `要回報 ${total} 人・已回報 ${done} 人・還缺 ${left} 人`
        : "沒有要回報的對象，按一下即可結束";
      return `
        <div class="notice-item">
          <div class="notice-item-info">
            <span class="notice-when">${when}結束</span>
            <span class="notice-name">${escapeHtml(ev.name)}</span>
            <span class="notice-type">${escapeHtml(ev.type || "")}</span>
            <span class="notice-summary${total && left === 0 ? "" : " notice-warn"}">${summary}</span>
          </div>
          <button type="button" class="btn-primary btn-small" data-report-event="${ev.id}">回報參與狀況</button>
        </div>`;
    })
    .join("");
  reportNotice.classList.remove("hidden");
}

reportNoticeList.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-report-event]");
  if (!btn) return;
  openReportModal(btn.dataset.reportEvent);
});

let reportingEventId = null;
// 按了「重新回報」、還沒重新送出的那幾位。記著才能在視窗被重畫時
// （別人也在回報同一場）維持在可以填的樣子，不會跳回已回報的結果。
let redoingIds = new Set();
// 打開這個視窗時，這場是不是「已經回報完」的狀態
let reportingWasDone = false;
// 哪一位「還不在名單上」的人正在挑對應的名單，以及挑人用的搜尋字串
let pickingGuestId = null;
let guestPickQuery = "";

function openReportModal(eventId) {
  reportingEventId = eventId;
  redoingIds = new Set();
  pickingGuestId = null;
  guestPickQuery = "";
  // 這場本來就已經回報完了＝這次是進來改的，不是來收尾的
  reportingWasDone = !!allEvents.find((x) => x.id === eventId)?.attendanceReported;
  renderReportModal();
  reportModal.classList.remove("hidden");
  // 可能是從「活動管理」裡按進來的，要疊在那個對話框上面
  reportModal.classList.add("is-stacked");
}

// 這個人的身分（自己那一階以上的人在 allEntries 裡看不到，改查姓名索引）
function entryRank(entryId) {
  const seen = allEntries.find((en) => en.id === entryId);
  if (seen) return Number(seen.roleRank) || 0;
  const indexed = rosterNames.find((r) => r.id === entryId);
  return indexed ? Number(indexed.roleRank) || 0 : 0;
}

// 我回報得動這一位嗎？寫得進去的條件跟安全規則同一條線：他的身分要比我低。
// 同階（或更高）的人只能由學長姐回報；被檢視身分擋住的人要先切回自己的身分。
function reportPermission(entryId) {
  // 還不在名單上的人：沒有名單可以寫紀錄，要先轉成正式名單
  if (isGuestId(entryId)) return "guest";
  if (entryRank(entryId) >= myRank) return "senior";
  if (!allEntries.some((en) => en.id === entryId)) return "hidden";
  return "ok";
}

function renderReportModal() {
  const ev = allEvents.find((x) => x.id === reportingEventId);
  if (!ev) return;
  reportEventLabel.textContent = `${ev.name}（${eventEndDate(ev)}${ev.type ? `・${ev.type}` : ""}）`;

  // 自己不列出來——自己有沒有到不用自己回報
  const rows = reportTargets(ev)
    .filter((id) => id !== myEntryId)
    .map((id) => {
      const reported = (ev.reports || {})[id] || null;
      const redoing = redoingIds.has(id);
      return {
        id,
        name: entryName(id) || "（對象已刪除）",
        done: redoing ? null : reported,
        // 正在重新回報：原本填過的內容當底稿，不用整段重打
        draft: redoing && reported ? { came: reported.came, note: reported.note || "" } : null,
        permission: reportPermission(id),
      };
    });

  const { total, done, left } = reportProgress(ev);
  reportProgressEl.textContent = total
    ? `要回報 ${total} 位，已回報 ${done} 位，還缺 ${left} 位。`
    : "這場沒有要回報的對象，按「回報完成」即可關掉提醒。";
  reportProgressEl.classList.toggle("is-done", total > 0 && left === 0);

  // 別人回報時這個視窗會重畫，先把還沒送出的內容記下來，畫完再填回去
  const typed = new Map();
  reportList.querySelectorAll(".report-row:not(.is-done):not(.is-locked)").forEach((row) => {
    typed.set(row.dataset.id, {
      came: row.querySelector(".report-came").value,
      note: row.querySelector(".report-note").value,
    });
  });

  reportList.innerHTML = rows.length
    ? rows.map(reportRowHtml).join("")
    : `<p class="hint-text">這場活動沒有你可以回報的對象。若還有人沒回報，要由學長姐處理；不然可以按「回報完成」關掉提醒。</p>`;

  for (const [id, val] of typed) {
    const row = reportList.querySelector(`.report-row[data-id="${CSS.escape(id)}"]`);
    if (!row || row.classList.contains("is-done") || row.classList.contains("is-locked")) continue;
    row.querySelector(".report-came").value = val.came;
    row.querySelector(".report-note").value = val.note;
  }
  applyReportRowState();
}

// 名單上有沒有同一個人：用全單位的姓名索引比對（不受身分階梯限制，
// 不然看不到高階名單的人會以為「名單上沒有」而重複建一筆）。
// 名字完全一樣的排前面，其次是包含關係（「陳小華」對得上「陳小華(資工)」）。
function rosterMatches(name, query = "") {
  const q = (query || name || "").trim();
  if (!q) return [];
  const exact = [];
  const partial = [];
  rosterNames.forEach((r) => {
    const n = (r.name || "").trim();
    if (!n) return;
    if (n === q) exact.push(r);
    else if (n.includes(q) || q.includes(n)) partial.push(r);
  });
  return [...exact, ...partial];
}

// 「已在名單中」展開的挑人清單：可以改搜尋字串找別的寫法
function guestPickerHtml(r) {
  const query = guestPickQuery;
  const hits = rosterMatches(r.name, query).slice(0, 12);
  return `
    <div class="guest-picker">
      <input type="text" class="guest-picker-input" data-guest="${escapeHtml(r.id)}"
             value="${escapeHtml(query || r.name || "")}" placeholder="搜尋名單上的姓名" autocomplete="off" />
      <div class="guest-picker-list">
        ${
          hits.length
            ? hits
                .map(
                  (h) => `
          <button type="button" class="guest-picker-item" data-pick-entry="${escapeHtml(h.id)}" data-guest="${escapeHtml(r.id)}">
            <span class="guest-picker-name">${escapeHtml(h.name || "")}</span>
            ${h.department ? `<span class="guest-picker-meta">${escapeHtml(h.department)}</span>` : ""}
            ${h.gender ? `<span class="guest-picker-meta">${escapeHtml(h.gender)}</span>` : ""}
          </button>`
                )
                .join("")
            : `<p class="hint-text">名單上找不到「${escapeHtml(query || r.name || "")}」——那就按「加入名單」建一筆。</p>`
        }
      </div>
    </div>`;
}

function reportRowHtml(r) {
  const name = escapeHtml(r.name);
  // 已經有人回報過的就顯示結果，要改再按「重新回報」
  if (r.done) {
    const who = r.done.by ? `・${escapeHtml(r.done.by)}` : "";
    return `
      <div class="report-row is-done" data-id="${escapeHtml(r.id)}">
        <div class="report-row-head">
          <span class="report-name">${name}</span>
          <span class="report-result ${r.done.came ? "is-came" : "is-absent"}">${
            r.done.came ? "有參加" : "沒參加"
          }</span>
          ${
            r.permission === "ok"
              ? `<button type="button" class="btn-link-plain" data-report-redo="${escapeHtml(r.id)}">重新回報</button>`
              : ""
          }
        </div>
        ${r.done.note ? `<div class="report-done-note">${escapeHtml(r.done.note)}</div>` : ""}
        <div class="report-done-by">已回報${who}</div>
      </div>`;
  }
  // 還不在名單上的人：先把他建成名單，才有地方寫活動紀錄
  if (r.permission === "guest") {
    const open = pickingGuestId === r.id;
    const hits = rosterMatches(r.name);
    return `
      <div class="report-row is-locked is-guest" data-id="${escapeHtml(r.id)}">
        <div class="report-row-head">
          <span class="report-name">${name}</span>
          <span class="report-locked">還不在名單上</span>
          <button type="button" class="btn-secondary btn-small" data-report-pick="${escapeHtml(r.id)}">${
            open ? "取消" : "已在名單中"
          }</button>
          <button type="button" class="btn-primary btn-small" data-report-convert="${escapeHtml(r.id)}">加入名單</button>
        </div>
        ${
          open
            ? guestPickerHtml(r)
            : `<div class="report-guest-hint">${
                hits.length
                  ? `名單上有 ${hits.length} 位名字對得上（${escapeHtml(
                      hits.slice(0, 3).map((h) => h.name).join("、")
                    )}${hits.length > 3 ? "…" : ""}）——按「已在名單中」挑一位對應過去，不要重複建。`
                  : "建好之後這場活動的邀約就會指到他，再回來回報。"
              }</div>`
        }
      </div>`;
  }
  // 同階以上的人我改不動，請學長姐來
  if (r.permission !== "ok") {
    return `
      <div class="report-row is-locked" data-id="${escapeHtml(r.id)}">
        <div class="report-row-head">
          <span class="report-name">${name}</span>
          <span class="report-locked">${
            r.permission === "senior" ? "請學長姐填寫" : "請先切回自己的身分再回報"
          }</span>
        </div>
      </div>`;
  }
  // 重新回報時 draft 帶著上次填的內容；沒有 draft 就是全新的一列（預設有參加）
  const absent = r.draft?.came === false;
  return `
    <div class="report-row" data-id="${escapeHtml(r.id)}">
      <div class="report-row-head">
        <span class="report-name">${name}</span>
        <select class="report-came">
          <option value="yes" ${absent ? "" : "selected"}>有參加</option>
          <option value="no" ${absent ? "selected" : ""}>沒參加</option>
        </select>
        <button type="button" class="btn-primary btn-small" data-report-one="${escapeHtml(r.id)}">回報</button>
      </div>
      <textarea class="report-note" rows="2">${escapeHtml(r.draft?.note || "")}</textarea>
    </div>`;
}

// 有參加填「反應」，沒參加填「原因」——兩邊都留得下紀錄，只是寫到不同地方
function applyReportRowState() {
  reportList.querySelectorAll(".report-row:not(.is-done):not(.is-locked)").forEach((row) => {
    const came = row.querySelector(".report-came").value === "yes";
    const note = row.querySelector(".report-note");
    row.classList.toggle("is-came", came);
    row.classList.toggle("is-absent", !came);
    note.placeholder = came ? "他的反應（選填，會寫進活動紀錄）" : "沒來的原因（選填，會寫進聯絡紀錄）";
  });
}

reportList.addEventListener("change", (e) => {
  if (e.target.closest(".report-came")) applyReportRowState();
});

function closeReportModal() {
  reportModal.classList.add("hidden");
  reportModal.classList.remove("is-stacked");
  reportingEventId = null;
  reportingWasDone = false;
}

async function markEventReported(ev, attendedIds) {
  await updateDoc(unitDoc(EVENTS_COLLECTION, ev.id), {
    attendanceReported: true,
    attendedIds,
    reportedAt: serverTimestamp(),
    reportedBy: auth.currentUser?.email || null,
  });
}

// 回報之後這個人的活動紀錄與聯絡紀錄該長什麼樣子。
// 有參加寫進活動紀錄，沒參加寫進聯絡紀錄（寫成活動紀錄會讓參與度變高）。
// prev 是上一次的回報內容（只有「重新回報」才有）：先把上次寫出去的那一筆撤掉，
// 再照這次的填法寫回去，不然名單上留著的還是舊的說法，改了也沒用。
// 只撤「還是我們當初寫的那個樣子」的那一筆——已經被別人或 AI 改過、補述過的就留著，
// 不去動人家寫的東西。
function recordsAfterReport({ entry, eventName, date, came, note, prev }) {
  const prevNote = (prev?.note || "").trim();
  const sameEvent = (a) => (a.activity || "").trim() === eventName.trim() && a.date === date;
  const absentText = (n) => `未參加「${eventName}」：${n}`;
  let activities = entry.activities || [];
  let talks = entry.talks || [];
  let changed = false;

  if (prev) {
    if (prev.came) {
      const clean = activities.filter((a) => !(sameEvent(a) && (a.reaction || "").trim() === prevNote));
      if (clean.length !== activities.length) {
        activities = clean;
        changed = true;
      }
    } else if (prevNote) {
      const clean = talks.filter(
        (t) => !(t.date === date && (t.content || "").trim() === absentText(prevNote))
      );
      if (clean.length !== talks.length) {
        talks = clean;
        changed = true;
      }
    }
  }

  if (came) {
    // 同一場活動同一天已經有紀錄就不重複寫
    const idx = activities.findIndex(sameEvent);
    if (idx < 0) {
      activities = [...activities, { activity: eventName, date, reaction: note }];
      changed = true;
    } else if (prev && note && (activities[idx].reaction || "").trim() !== note) {
      // 走到這裡表示那一筆被動過（不然上面就撤掉了），所以補在後面而不是蓋掉
      const current = (activities[idx].reaction || "").trim();
      activities = activities.map((a, i) =>
        i === idx ? { ...a, reaction: current ? `${current}\n${note}` : note } : a
      );
      changed = true;
    }
  } else if (note) {
    const content = absentText(note);
    if (!talks.some((t) => t.date === date && (t.content || "").trim() === content)) {
      talks = [...talks, { date, content }];
      changed = true;
    }
  }

  return { activities, talks, changed };
}

// 一位一位回報：先把紀錄寫進他的名單，再把「這一位回報過了」記在活動上。
// 全部回報完才把活動標成已回報，提醒才會消失。
async function submitOneReport(entryId, btn) {
  const ev = allEvents.find((x) => x.id === reportingEventId);
  if (!ev) return;
  const row = reportList.querySelector(`.report-row[data-id="${CSS.escape(entryId)}"]`);
  if (!row) return;
  const came = row.querySelector(".report-came").value === "yes";
  const note = row.querySelector(".report-note").value.trim();
  const date = eventEndDate(ev);
  // 這次是「重新回報」的話，上一次寫出去的那一筆要跟著更正，
  // 不然名單上留著的還是舊的說法（改了也沒用）。
  const redo = redoingIds.has(entryId);
  const entry = allEntries.find((en) => en.id === entryId);
  const ref = entry && entryRef(entry);
  if (!ref) {
    reportStatus.textContent = `${entryName(entryId)} 這一筆你改不動，請學長姐回報。`;
    return;
  }

  btn.disabled = true;
  reportStatus.textContent = "處理中...";
  try {
    const { activities, talks, changed } = recordsAfterReport({
      entry,
      eventName: ev.name,
      date,
      came,
      note,
      // 重新回報時才有「上一次」；第一次回報就是單純新增
      prev: redo ? (ev.reports || {})[entryId] || null : null,
    });

    if (changed) {
      await updateDoc(ref, {
        activities,
        talks,
        updatedAt: serverTimestamp(),
        updatedBy: auth.currentUser?.email || null,
      });
    }

    const reports = {
      ...(ev.reports || {}),
      [entryId]: {
        came,
        note,
        by: auth.currentUser?.email || null,
        at: new Date().toISOString(),
      },
    };
    const targets = reportTargets(ev);
    const allDone = targets.every((id) => reports[id]);
    await updateDoc(unitDoc(EVENTS_COLLECTION, ev.id), {
      reports,
      ...(allDone
        ? {
            attendanceReported: true,
            attendedIds: targets.filter((id) => reports[id]?.came),
            reportedAt: serverTimestamp(),
            reportedBy: auth.currentUser?.email || null,
          }
        : {}),
    });
    redoingIds.delete(entryId); // 送出去了，這一列可以回到已回報的樣子
    reportStatus.textContent = allDone
      ? "全部回報完了，提醒會消失。"
      : `已回報 ${entryName(entryId)}。`;
    logUpdate(
      "report",
      `回報「${entryName(entryId)}」在「${ev.name}」${came ? "有參加" : "沒參加"}`,
      entry,
      note ? `${came ? "反應" : "沒來的原因"}：${note}` : ""
    );
    // 收尾的最後一位送出就關起來；但如果是進來改已經回報完的那種，
    // 改一位就把視窗關掉很擾人，留著讓他繼續改。
    if (allDone && !reportingWasDone) closeReportModal();
  } catch (err) {
    btn.disabled = false;
    reportStatus.textContent =
      err.code === "permission-denied"
        ? `${entryName(entryId)} 這一筆你改不動，請學長姐回報。`
        : "回報失敗：" + err.message;
  }
}

// 回報錯了要能改：把那一列還原成可以填的樣子，
// 並且把上次回報的「有沒有參加」與那段文字帶回輸入框——多半只是要補一兩句，
// 不是整段重寫。
function redoReport(entryId) {
  const ev = allEvents.find((x) => x.id === reportingEventId);
  if (!ev) return;
  const row = reportList.querySelector(`.report-row[data-id="${CSS.escape(entryId)}"]`);
  if (!row) return;
  const prev = (ev.reports || {})[entryId] || null;
  redoingIds.add(entryId);
  row.outerHTML = reportRowHtml({
    id: entryId,
    name: entryName(entryId) || "（對象已刪除）",
    done: null,
    draft: prev ? { came: prev.came, note: prev.note || "" } : null,
    permission: reportPermission(entryId),
  });
  applyReportRowState();
}

// 把「還不在名單上」的那一位轉成正式名單：開新增名單的視窗、帶入名字，
// 存檔之後（entryForm 的 submit）再把這場活動的邀約指到新建的那一筆。
let convertingGuest = null; // { eventId, guestId, name }

function startGuestConversion(guestId) {
  const ev = allEvents.find((x) => x.id === reportingEventId);
  if (!ev) return;
  convertingGuest = { eventId: ev.id, guestId, name: entryName(guestId) };
  closeReportModal();
  openModal();
  fieldName.value = convertingGuest.name;
  modalTitle.textContent = "加入名單";
  scopeHint.textContent = `建好之後，「${ev.name}」的邀約就會指到這一筆。`;
  fieldDepartment.focus();
}

// 新名單建好了：把活動裡那個假 id 換成真的 entryId，來賓標記跟著消失
async function finishGuestConversion(newEntryId) {
  const job = convertingGuest;
  convertingGuest = null;
  if (!job) return;
  const ev = allEvents.find((x) => x.id === job.eventId);
  if (!ev) return;
  const invites = (ev.invites || []).map((i) =>
    i.entryId === job.guestId ? { ...i, entryId: newEntryId, guestName: null } : i
  );
  try {
    await updateDoc(unitDoc(EVENTS_COLLECTION, job.eventId), {
      invites,
      updatedAt: serverTimestamp(),
      updatedBy: auth.currentUser?.email || null,
    });
    if (editingEventId === job.eventId) {
      editingEventInvites = invites;
      renderInviteList();
    }
    alert(`「${job.name}」已加入名單，這場活動的邀約也指到他了。`);
  } catch (err) {
    alert("名單建好了，但活動邀約沒更新成功：" + err.message);
  }
}

// 把這場活動裡的某個「還不在名單上」換成名單上已經有的那一位。
// 如果那一位本來就在這場的邀約裡（例如他自己回覆過），就把來賓那筆併掉，
// 不要變成同一個人出現兩次。
function invitesAfterLink(list, guestId, entryId) {
  const already = (list || []).some((i) => i.entryId === entryId);
  return (list || [])
    .filter((i) => !(already && i.entryId === guestId))
    .map((i) => (i.entryId === guestId ? { ...i, entryId, guestName: null } : i));
}

async function linkGuestToEntry(guestId, entryId) {
  const ev = allEvents.find((x) => x.id === reportingEventId);
  if (!ev) return;
  const already = (ev.invites || []).some((i) => i.entryId === entryId);
  const invites = invitesAfterLink(ev.invites, guestId, entryId);
  try {
    await updateDoc(unitDoc(EVENTS_COLLECTION, ev.id), {
      invites,
      updatedAt: serverTimestamp(),
      updatedBy: auth.currentUser?.email || null,
    });
    if (editingEventId === ev.id) {
      editingEventInvites = invites;
      renderInviteList();
    }
    pickingGuestId = null;
    guestPickQuery = "";
    reportStatus.textContent = `已對應到名單上的「${entryName(entryId)}」${
      already ? "（原本就在這場活動裡，已合併）" : ""
    }。`;
  } catch (err) {
    alert("對應失敗：" + err.message);
  }
}

reportList.addEventListener("input", (e) => {
  const box = e.target.closest(".guest-picker-input");
  if (!box) return;
  guestPickQuery = box.value;
  // 重畫整份清單會讓游標跑掉，所以只換挑人的那一段
  const row = box.closest(".report-row");
  const target = allEvents
    .find((x) => x.id === reportingEventId)
    ?.invites?.find((i) => i.entryId === row?.dataset.id);
  if (!row || !target) return;
  const list = row.querySelector(".guest-picker-list");
  const fresh = document.createElement("div");
  fresh.innerHTML = guestPickerHtml({ id: row.dataset.id, name: entryName(row.dataset.id) });
  list.innerHTML = fresh.querySelector(".guest-picker-list").innerHTML;
});

reportList.addEventListener("click", (e) => {
  // 「已在名單中」：展開／收起挑人清單
  const pick = e.target.closest("[data-report-pick]");
  if (pick) {
    const id = pick.dataset.reportPick;
    pickingGuestId = pickingGuestId === id ? null : id;
    guestPickQuery = "";
    renderReportModal();
    reportList.querySelector(".guest-picker-input")?.focus();
    return;
  }
  const chosen = e.target.closest("[data-pick-entry]");
  if (chosen) {
    linkGuestToEntry(chosen.dataset.guest, chosen.dataset.pickEntry);
    return;
  }
  const convert = e.target.closest("[data-report-convert]");
  if (convert) {
    startGuestConversion(convert.dataset.reportConvert);
    return;
  }
  const one = e.target.closest("[data-report-one]");
  if (one) {
    submitOneReport(one.dataset.reportOne, one);
    return;
  }
  const redo = e.target.closest("[data-report-redo]");
  if (redo) redoReport(redo.dataset.reportRedo);
});

// 從活動編輯裡進回報：回報過的活動不會再出現在提醒列，這是唯一的入口
eventReportBtn.addEventListener("click", () => {
  if (editingEventId) openReportModal(editingEventId);
});

reportCloseBtn.addEventListener("click", closeReportModal);
reportModal.addEventListener("click", (e) => {
  if (e.target === reportModal) closeReportModal();
});
// 回報完成：不等每一位都回報，直接把這場結掉，提醒就不再出現。
// 剩下的人多半是只有學長姐才填得動的，總得有人能收尾。
reportDoneBtn.addEventListener("click", async () => {
  const ev = allEvents.find((x) => x.id === reportingEventId);
  if (!ev) return;
  const { left } = reportProgress(ev);
  if (
    !confirm(
      `「${ev.name}」的回報就到這裡嗎？${left ? `\n\n還有 ${left} 位沒回報。` : ""}\n\n` +
        "提醒會對所有人消失，之後仍可在活動管理裡手動補紀錄。"
    )
  ) {
    return;
  }
  try {
    // 已經回報過「有參加」的人照舊算進出席名單
    const reports = ev.reports || {};
    await markEventReported(
      ev,
      reportTargets(ev).filter((id) => reports[id]?.came)
    );
    closeReportModal();
    renderReportNotice();
  } catch (err) {
    reportStatus.textContent = "標記失敗：" + err.message;
  }
});

// ---------- 更新動態 ----------
// 誰更新了什麼，記成一份流水帳（append-only，規則層擋住修改與刪除）。
// 每一筆只存一句現成的描述：要顯示的時候不必再去湊資料，
// 就算對象之後被刪掉，這筆紀錄也還讀得懂。
const UPDATE_KINDS = {
  entry: "名單",
  talk: "聯絡紀錄",
  activity: "活動紀錄",
  heat: "熱度",
  invite: "邀約狀況",
  report: "參與回報",
  event: "活動",
  note: "成全備註",
  // 班務系統這幾種
  classEntry: "班務名單",
  lesson: "上課紀錄",
  record: "佛規／背誦",
  course: "課程",
};

// 類型的下拉只列出這個系統有的那幾種
const SYSTEM_KINDS = {
  dao: ["entry", "talk", "activity", "heat", "invite", "report", "event", "note"],
  class: ["classEntry", "lesson", "record", "course"],
};

// 這一筆動態是關於誰：對象的身分決定誰看得到（跟名單同一條階梯）。
// 不是針對某個人的（新增活動、匯入課程…）就當 0，那是大家都看得到的事。
function targetRankOf(entry) {
  return String(Math.min(4, Math.max(0, Number(entry?.roleRank) || 0)));
}

// 道務的動態：存在 daoUpdates/{對象身分}/items 底下。
// 把身分放進路徑，查詢才能一階一階分開查、每一條都落在讀得到的範圍內
// （Firestore 沒辦法過濾查詢結果，查到讀不到的文件整個查詢就會被拒絕）。
// detail 是那個動作實際打了什麼字（反應、理由、備註…），收在動態的「詳細」裡。
// 放得進來是因為這份流水帳已經照身分階梯分路徑了：看得到這一條的人，
// 本來就看得到這個對象。
async function logUpdate(kind, text, target = null, detail = "") {
  if (!myUnitId || !text) return;
  const targetRank = targetRankOf(target);
  try {
    await addDoc(
      collection(db, "units", myUnitId, DAO_UPDATES_COLLECTION, targetRank, "items"),
      {
        kind,
        text,
        detail: detail || "",
        targetRank, // 規則會檢查它跟路徑一致
        targetId: target?.id || null, // 用來把「自己被更新」那幾筆藏起來
        by: auth.currentUser?.email || null,
        byName: myDisplayName(),
        at: serverTimestamp(),
      }
    );
  } catch (err) {
    noteLogFailure(err);
  }
}

// 記不成流水帳不該讓原本的操作看起來像失敗了，但也不能完全不吭聲：
// 之前連 permission-denied 都吞掉，結果規則一沒跟上，動態就無聲無息停止累積，
// 畫面上看起來只是「最近都沒有人做事」。留著給動態視窗顯示。
function noteLogFailure(err) {
  console.error("寫入更新動態失敗", err);
  updatesWriteNote =
    err.code === "permission-denied"
      ? "權限不足（安全規則可能還沒重新發布）"
      : err.message || String(err);
}

// 班務的動態：班務沒有身分階梯，一個集合就好
async function logClassUpdate(kind, text, detail = "") {
  if (!myUnitId || !text) return;
  try {
    await addDoc(unitCol(CLASS_UPDATES_COLLECTION), {
      kind,
      text,
      detail: detail || "",
      by: auth.currentUser?.email || null,
      byName: myDisplayName(),
      at: serverTimestamp(),
    });
  } catch (err) {
    noteLogFailure(err);
  }
}

// 標籤篩選：一個都沒選就全部顯示；有選就只留帶有其中任一標籤的人
function matchesTagFilter(entry) {
  if (selectedTags.size === 0) return true;
  const tags = entry.tags || [];
  return tagMatchMode === "all"
    ? [...selectedTags].every((t) => tags.includes(t))
    : tags.some((t) => selectedTags.has(t));
}

// 目前名單上出現過的所有標籤，常用的排前面（標籤輸入框的搜尋來源）
// 聯絡人的建議名單：已經被指定過的人優先（常用的排前面），再補上名單上的人
// 卡片上的聯絡人：主要那一位排前面並標「主要」，其他接著列
function contactLine(entry) {
  const main = (entry.contact || "").trim();
  const others = (entry.contacts || []).map((c) => (c || "").trim()).filter((c) => c && c !== main);
  if (!main && others.length === 0) return "";
  const parts = [];
  if (main) parts.push(`${escapeHtml(main)}<span class="contact-main">主要</span>`);
  parts.push(...others.map((c) => escapeHtml(c)));
  return `<div class="person-meta">聯絡人：${parts.join("、")}</div>`;
}

// 這一筆的聯絡人（主要 + 其他），去掉空白與重複
function contactsOf(entry) {
  return [...new Set([entry?.contact, ...(entry?.contacts || [])].map((c) => (c || "").trim()).filter(Boolean))];
}

// 篩選用：名單上真的被指定過的聯絡人（不含只是名單上的人），常用的排前面
function usedContacts() {
  const counts = new Map();
  allEntries.forEach((en) =>
    contactsOf(en).forEach((c) => counts.set(c, (counts.get(c) || 0) + 1))
  );
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([name, n]) => ({ name, count: n }));
}

// 聯絡人篩選的選項：有人負責的名字才列，並附上他負責幾位
function renderContactFilter() {
  const keep = filterContact.value;
  const list = usedContacts();
  filterContact.innerHTML =
    `<option value="">所有聯絡人</option>` +
    list
      .map((c) => `<option value="${escapeHtml(c.name)}">${escapeHtml(c.name)}（${c.count}）</option>`)
      .join("");
  // 原本選的人如果已經沒有負責的對象了，就回到「所有聯絡人」
  filterContact.value = list.some((c) => c.name === keep) ? keep : "";
}

function knownContacts() {
  const counts = new Map();
  const bump = (name) => {
    const v = (name || "").trim();
    if (v) counts.set(v, (counts.get(v) || 0) + 1);
  };
  allEntries.forEach((en) => {
    bump(en.contact);
    (en.contacts || []).forEach(bump);
  });
  const used = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([n]) => n);
  const names = rosterNames.map((r) => (r.name || "").trim()).filter(Boolean);
  return [...new Set([...used, ...names])];
}

function knownTags() {
  const counts = new Map();
  allEntries.forEach((en) =>
    (en.tags || []).forEach((t) => {
      const tag = (t || "").trim();
      if (tag) counts.set(tag, (counts.get(tag) || 0) + 1);
    })
  );
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([t]) => t);
}

// ---------- 參與度與成全熱度（簡覽模式用） ----------
// 兩個指標都由既有紀錄推算，不另外儲存，所以永遠跟著資料自動更新。

// asOf 讓同一套指標可以回推到過去某一天（趨勢分析用），不給就是今天。
function daysSince(dateStr, asOf = null) {
  if (!dateStr) return null;
  const then = new Date(dateStr + "T00:00:00");
  if (Number.isNaN(then.getTime())) return null;
  return Math.floor(((asOf || new Date()) - then) / 86400000);
}

// 參與度：近兩週**參加了幾場**活動——看次數，不看比例。
// 比例會被「那陣子剛好辦幾場」牽著走：只辦一場、他來了就是 100%，
// 辦了五場、他來三場反而只有 60%。次數直接反映他最近出現得多不多。
const PARTICIPATION_DAYS = 14;
const PARTICIPATION_HIGH = 3; // 兩週 3 場以上
const PARTICIPATION_MID = 2; // 兩週 2 場
const PARTICIPATION_RULE =
  `近兩週（${PARTICIPATION_DAYS} 天）參加的場次：` +
  `${PARTICIPATION_HIGH} 場以上＝高、${PARTICIPATION_MID} 場＝中、1 場＝低、0 場＝無。` +
  `同一場活動只算一次。`;

function participationLevel(count, text) {
  if (count >= PARTICIPATION_HIGH) return { level: 3, label: "高", count, text };
  if (count >= PARTICIPATION_MID) return { level: 2, label: "中", count, text };
  if (count > 0) return { level: 1, label: "低", count, text };
  return { level: 0, label: "無", count, text };
}

// 參加過哪幾場：自己的活動紀錄算一場，活動管理裡回覆「已回覆可以」也算一場。
// 同一場活動兩邊都有時只算一次——用「活動名稱＋日期」辨識，光用名稱的話
// 每個月都辦的共修、獻供會被併成一場，次數就少算了。
function attendedSessions(entry, within) {
  const keys = new Set();
  (entry.activities || []).forEach((a) => {
    const name = (a.activity || "").trim();
    if (name && a.date && within(a.date)) keys.add(`${a.date}｜${name}`);
  });
  allEvents.forEach((ev) => {
    const name = (ev.name || "").trim();
    if (!name || !within(ev.date)) return;
    if (!(ev.invites || []).some((i) => i.entryId === entry.id && i.status === "已回覆可以")) return;
    // 他自己的活動紀錄裡已經有這一場（活動期間內、同名的那一筆）就不重複算。
    // 多日活動的紀錄多半記在最後一天，跟活動的起始日不一樣，所以比的是整段期間。
    const { start, end } = eventSpan(ev);
    const already = [...keys].some((k) => {
      const at = k.indexOf("｜");
      const date = k.slice(0, at);
      return k.slice(at + 1) === name && date >= start && date <= end;
    });
    if (!already) keys.add(`${end}｜${name}`);
  });
  return keys;
}

// 從頭到現在總共參加過幾場（不分期間）。參與度看的是「最近」熱不熱，
// 這個看的是「累積」——有些人來得久但最近淡了，兩個數字擺在一起才看得出來。
function totalAttended(entry) {
  return attendedSessions(entry, (dateStr) => !!dateStr).size;
}

function participation(entry, asOf = null) {
  const within = (dateStr) => {
    const d = daysSince(dateStr, asOf);
    return d !== null && d >= 0 && d < PARTICIPATION_DAYS;
  };
  const count = attendedSessions(entry, within).size;
  return participationLevel(count, `近兩週參加 ${count} 場\n${PARTICIPATION_RULE}`);
}

// 互動度：近兩週 14 天裡，有幾天跟他有互動（聯絡紀錄或活動紀錄）。
// 同一天多筆只算一天，避免一次補登很多筆就衝高。
const INTERACTION_DAYS = 14;
const INTERACTION_HIGH_DAYS = 4; // 約每週 2 次以上
const INTERACTION_MID_DAYS = 2; // 約每週 1 次
const INTERACTION_RULE =
  `近兩週（${INTERACTION_DAYS} 天）有互動的天數：` +
  `${INTERACTION_HIGH_DAYS} 天以上＝高、` +
  `${INTERACTION_MID_DAYS}–${INTERACTION_HIGH_DAYS - 1} 天＝中、1 天＝低、0 天＝無。` +
  `同一天多筆只算一天。`;

function interaction(entry, asOf = null) {
  const days = new Set(
    [...(entry.activities || []), ...(entry.talks || [])]
      .map((r) => r.date)
      .filter((d) => {
        const n = daysSince(d, asOf);
        return n !== null && n >= 0 && n < INTERACTION_DAYS;
      })
  );
  const count = days.size;
  const text = `近兩週有 ${count} 天互動\n${INTERACTION_RULE}`;
  if (count >= INTERACTION_HIGH_DAYS) return { level: 3, label: "高", count, text };
  if (count >= INTERACTION_MID_DAYS) return { level: 2, label: "中", count, text };
  if (count > 0) return { level: 1, label: "低", count, text };
  return { level: 0, label: "無", count, text };
}

// ---------- 成全熱度 ----------
// 基準值來自 AI 評估或手動設定（存在 entry.heat），代表「談話內容顯示他離下一階段有多近」；
// 顯示值再依「多久沒聯絡」衰減：每過一週降一級，提醒該再關心了。
const HEAT_LABELS = ["冷", "涼", "溫", "熱"];
const HEAT_DECAY_DAYS = 7;

// 最近一次互動（活動紀錄、聯絡紀錄，以及班務那邊有到的上課紀錄）距今幾天。
// 前天在新民班見過面，道務這裡就該顯示 2 天前，不然會誤以為很久沒關心他。
// 註：讀得到班務名單才算得進來（沒有班務權限的帳號看不到 classEntries）。
function touchDates(entry) {
  return [
    ...[...(entry.activities || []), ...(entry.talks || [])].map((r) => r.date),
    ...(myClassRank >= 1 ? classTouchDates(entry.id) : []),
  ].filter(Boolean);
}

function lastTouchDays(entry, asOf = null) {
  const dates = touchDates(entry)
    .filter((d) => {
      const n = daysSince(d, asOf);
      return n !== null && n >= 0; // 回推時不看那一天之後才發生的紀錄
    })
    .sort();
  if (dates.length === 0) return null;
  return daysSince(dates[dates.length - 1], asOf);
}

function heat(entry, asOf = null) {
  const h = entry.heat || {};
  let base = typeof h.level === "number" ? h.level : 0;
  const days = lastTouchDays(entry, asOf);
  // 回推過去某一天時，若那時候還沒有任何紀錄，就不能套用之後才評出來的熱度
  if (asOf && days === null && touchDates(entry).length > 0) base = 0;
  const weeks = days === null ? 0 : Math.floor(days / HEAT_DECAY_DAYS);
  const level = Math.max(0, base - weeks);
  return {
    level,
    base,
    days,
    weeks,
    label: HEAT_LABELS[level],
    reason: h.reason || "",
    source: h.source || "",
    assessed: typeof h.level === "number",
    decayed: weeks > 0 && base > level,
  };
}

// 熱度比上一個衰減週期（7 天前）是升是降：
// 剛聯絡過的人會從衰減中回升（▲），一直沒聯絡的則往下掉（▼）。
function heatTrend(entry, now = null) {
  const current = now || heat(entry);
  const before = heat(entry, new Date(Date.now() - HEAT_DECAY_DAYS * 86400000));
  const diff = current.level - before.level;
  if (diff === 0) return null;
  const from = HEAT_LABELS[before.level];
  const to = HEAT_LABELS[current.level];
  return diff > 0
    ? { dir: "up", mark: "▲", tip: `較一週前上升：${from} → ${to}` }
    : {
        dir: "down",
        mark: "▼",
        tip: `較一週前下降：${from} → ${to}${current.days !== null ? `（已 ${current.days} 天沒聯絡）` : ""}`,
      };
}

// ---------- 期間版指標（趨勢分析用） ----------
// 卡片上的指標看的是「現在」（近兩週的互動與參與）；趨勢分析看的是「那一段期間之內」：
// 週＝那一週內、月＝那一個月內、年＝那一年內。所以另外做一組吃 {start, end} 的算法。
function inPeriod(dateStr, period) {
  if (!dateStr) return false;
  const d = new Date(dateStr + "T00:00:00");
  if (Number.isNaN(d.getTime())) return false;
  return d >= period.start && d <= period.end;
}

function periodDays(period) {
  return Math.max(1, Math.round((period.end - period.start) / 86400000));
}

// 互動度：期間內有幾天有互動 ÷ 期間有幾天，用比例分級，
// 這樣一天、一週、一個月的格子都是同一把尺（門檻沿用卡片上的「兩週 4 天＝高」）。
function interactionIn(entry, period) {
  const days = new Set(
    [...(entry.activities || []), ...(entry.talks || [])]
      .map((r) => r.date)
      .filter((d) => inPeriod(d, period))
  );
  const count = days.size;
  const total = periodDays(period);
  const ratio = count / total;
  const text = `期間內 ${total} 天中有 ${count} 天互動`;
  if (ratio >= 2 / 7) return { level: 3, label: "高", count, text };
  if (ratio >= 1 / 7) return { level: 2, label: "中", count, text };
  if (count > 0) return { level: 1, label: "低", count, text };
  return { level: 0, label: "無", count, text };
}

// 參與度：期間內參加了幾場（換算成兩週的場次再分級）
function participationIn(entry, period) {
  const count = attendedSessions(entry, (dateStr) => inPeriod(dateStr, period)).size;
  // 一格可能是一天、一週或一個月，場次直接比會失真——換算成「兩週幾場」再分級，
  // 週／月／年三種尺度才對得起來（跟卡片上看到的是同一把尺）。
  const rate = count * (PARTICIPATION_DAYS / periodDays(period));
  const text = `期間內參加 ${count} 場（換算兩週約 ${rate.toFixed(1)} 場）\n${PARTICIPATION_RULE}`;
  return participationLevel(rate, text);
}

// 熱度沒有「期間內」的概念（它是一個當下的狀態），取期間結束那天的值
function heatIn(entry, period) {
  return heat(entry, period.end);
}

// 這個人在這段期間內有沒有留下紀錄（趨勢圖上標記用）
function recordsIn(entry, period) {
  const acts = (entry.activities || []).filter((a) => inPeriod(a.date, period));
  const talks = (entry.talks || []).filter((t) => inPeriod(t.date, period));
  return { acts, talks };
}

// ---------- 道氣 ----------
// 把三個指標合成一個總分：熱度佔六成（談得多深最重要），參與度、互動度各佔兩成。
// 每個指標都是 0–3 級，換算成 0–100 分。
const SPIRIT_WEIGHTS = { heat: 0.6, participation: 0.2, interaction: 0.2 };
const SPIRIT_LABELS = ["弱", "普", "佳", "強"];
const SPIRIT_RULE =
  `道氣＝熱度 ×${SPIRIT_WEIGHTS.heat} ＋ 參與度 ×${SPIRIT_WEIGHTS.participation} ＋ 互動度 ×${SPIRIT_WEIGHTS.interaction}，` +
  `每項 0–3 級換算成 0–100 分：73 分以上＝強、47 分以上＝佳、1 分以上＝普、0 分＝弱。`;

function spiritFrom(h, p, a) {
  const raw =
    h * SPIRIT_WEIGHTS.heat + p * SPIRIT_WEIGHTS.participation + a * SPIRIT_WEIGHTS.interaction;
  const score = Math.round((raw / 3) * 100);
  const level = score >= 73 ? 3 : score >= 47 ? 2 : score > 0 ? 1 : 0;
  return {
    level,
    score,
    label: SPIRIT_LABELS[level],
    text: `道氣 ${score} 分（熱度 ${HEAT_LABELS[h]}、參與 ${["無", "低", "中", "高"][p]}、互動 ${["無", "低", "中", "高"][a]}）\n${SPIRIT_RULE}`,
  };
}

// 卡片上的道氣（看現在）
function spirit(entry, asOf = null) {
  return spiritFrom(
    heat(entry, asOf).level,
    participation(entry, asOf).level ?? 0, // 那段期間沒活動就當 0
    interaction(entry, asOf).level
  );
}

// 趨勢分析的道氣（看那一段期間內）
function spiritIn(entry, period) {
  return spiritFrom(
    heatIn(entry, period).level,
    participationIn(entry, period).level ?? 0,
    interactionIn(entry, period).level
  );
}

// ---------- 小卡上的「接下來」 ----------
// 他接下來要去的活動：還沒結束、而且他回覆可以的。
// 待回覆與回覆不確定的也列出來但另外標記——那幾場正是還要再追的；
// 「預定邀約」還沒問過人、回覆不行的就不列。
const UPCOMING_LIMIT = 4;
const UPCOMING_STATUSES = ["已回覆可以", "已邀約待回覆", "回覆不確定"];

function upcomingEventsFor(entry) {
  const todayStr = ymd(new Date());
  return allEvents
    .map((ev) => {
      if ((eventEndDate(ev) || ev.date || "") < todayStr) return null;
      const status = (ev.invites || []).find((i) => i.entryId === entry.id)?.status || "";
      return UPCOMING_STATUSES.includes(status) ? { ev, status } : null;
    })
    .filter(Boolean)
    .sort((a, b) => (a.ev.date || "").localeCompare(b.ev.date || ""));
}

// 活動日期寫成「今天／明天／10/18（六）」——看小卡的人要的是「還有幾天」
function upcomingDateText(dateStr) {
  const days = daysSince(dateStr);
  if (days === 0) return "今天";
  if (days === -1) return "明天";
  const d = new Date(dateStr + "T00:00:00");
  if (Number.isNaN(d.getTime())) return dateStr || "未定";
  return `${d.getMonth() + 1}/${d.getDate()}（${WEEKDAYS[d.getDay()]}）`;
}

// 一場一個圓角標籤（日期＋活動名），不是一行一行的純文字
function upcomingHtml(entry) {
  if (!showUpcoming) return "";
  const list = upcomingEventsFor(entry);
  if (!list.length) return "";
  const shown = list.slice(0, UPCOMING_LIMIT);
  const rest = list.length - shown.length;
  const chips = shown
    .map(({ ev, status }) => {
      const yes = status === "已回覆可以";
      const tip = `${ev.date || ""}${ev.type ? `・${ev.type}` : ""}・${status}`;
      return `
        <span class="upcoming-chip ${yes ? "is-yes" : "is-pending"}" title="${escapeHtml(tip)}">
          <span class="upcoming-date">${escapeHtml(upcomingDateText(ev.date))}</span>
          <span class="upcoming-name">${escapeHtml(ev.name || "未命名活動")}</span>
          ${yes ? "" : `<span class="upcoming-flag">待回覆</span>`}
        </span>`;
    })
    .join("");
  return `
    <div class="card-upcoming">
      <span class="field-label">接下來</span>
      <div class="upcoming-chips">${chips}${
        rest > 0 ? `<span class="upcoming-more">還有 ${rest} 場</span>` : ""
      }</div>
    </div>`;
}

// ---------- Render（卡片式名單） ----------
// 畫面上實際看得到的那幾位，照目前的排序排好。
// 匯出也用這一份，匯出的內容才跟眼前的名單完全一致。
function visibleEntries() {
  const searchTerm = searchInput.value.trim().toLowerCase();
  const statusVal = filterStatus.value;
  const contactVal = filterContact.value;
  const scopeVal = filterScope.value;

  const filtered = allEntries.filter((entry) => {
    if (scopeVal && (entry._scope || "team") !== scopeVal) return false;
    if (!matchesTagFilter(entry)) return false;
    // 點了趨勢圖上的色塊之後，名單卡只留那一群人
    if (trendFilterIds && !trendFilterIds.has(entry.id)) return false;
    if (statusVal && entry.status !== statusVal) return false;
    // 聯絡人篩選：主要或其他聯絡人是他都算
    if (contactVal && !contactsOf(entry).includes(contactVal)) return false;
    if (searchTerm) {
      const haystack = [
        entry.name,
        entry.department,
        entry.contactMethod,
        getBackground(entry),
        entry.contact,
        (entry.contacts || []).join(" "),
        (entry.tags || []).join(" "),
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(searchTerm)) return false;
    }
    return true;
  });

  // 排序在篩選之後，兩種模式（和匯出）才會用到同一套
  return sortEntries(filtered);
}

function renderEntries() {
  const sorted = visibleEntries();
  // 只有「自訂順序」拖得動——照熱度或狀況排的時候，拖出來的位置留不住。
  // 篩選中也拖得動：被篩掉的人會留在原位（見 persistOrderFromDom）。
  const canReorder = sortBy === "manual";

  entriesList.innerHTML = "";
  entriesList.classList.toggle("compact-mode", viewMode === "heat");
  // 按鈕照樣畫出來，只是整排收起來——換個開關就回來，不必重畫
  entriesList.classList.toggle("hide-card-actions", !showActions);

  if (sorted.length === 0) {
    entriesList.innerHTML = '<p class="empty-text">尚無資料</p>';
    return;
  }

  if (viewMode === "heat") {
    renderHeatList(sorted, canReorder);
    return;
  }

  // 長文字欄位包進可收合容器：預設只顯示前幾行，點一下展開/收合
  const field = (label, html) =>
    html
      ? `<div class="card-field"><span class="field-label">${label}</span><div class="cell-clamp" title="點一下展開／收合">${html}</div></div>`
      : "";

  const tagsHtml = (tags) =>
    Array.isArray(tags) && tags.length
      ? `<div class="card-tags">${tags
          .map((t) => `<span class="tag-chip">${escapeHtml(t)}</span>`)
          .join("")}</div>`
      : "";

  // 紀錄類欄位：直接顯示最近幾筆（新到舊），其餘用「還有 N 筆」帶過。
  // 比整段收合直觀——一眼就看到最新動態，完整歷程點按鈕開紀錄視窗看。
  const recordField = (label, records, itemHtml) => {
    const list = sortByDateDesc(records);
    if (list.length === 0) return "";
    const shown = list.slice(0, RECORD_PREVIEW_COUNT).map(itemHtml).join("");
    const rest = list.length - RECORD_PREVIEW_COUNT;
    const more = rest > 0 ? `<div class="record-more">還有 ${rest} 筆…</div>` : "";
    return `<div class="card-field"><span class="field-label">${label}</span>${shown}${more}</div>`;
  };

  sorted.forEach((entry) => {
    const card = document.createElement("div");
    card.className = "person-card" + (canReorder ? " draggable" : "");
    card.dataset.id = entry.id;
    if (canReorder) card.draggable = true;
    card.innerHTML = `
      <div class="person-card-header">
        <span class="person-name">${escapeHtml(entry.name)}</span>
        ${entry._scope === "personal" ? `<span class="scope-badge">個人</span>` : ""}
        ${entry.gender ? `<span class="gender-badge ${entry.gender === "坤" ? "gender-kun" : "gender-qian"}">${escapeHtml(entry.gender)}</span>` : ""}
        ${entry.department ? `<span class="person-meta">${escapeHtml(entry.department)}</span>` : ""}
        ${entry.status ? `<span class="status-badge">${escapeHtml(entry.status)}</span>` : ""}
      </div>
      ${tagsHtml(entry.tags)}
      ${contactLine(entry)}
      ${upcomingHtml(entry)}
      ${field("聯絡方式", escapeHtml(entry.contactMethod))}
      ${entry.recommendedActivity ? `<div class="card-recommend"><span class="field-label">推薦活動</span>${escapeHtml(entry.recommendedActivity)}</div>` : ""}
      ${field("背景", escapeHtml(getBackground(entry)))}
      ${showStrategy ? field("策略", escapeHtml(entry.strategy)) : ""}
      ${showMethod ? field("做法", escapeHtml(entry.method)) : ""}
      ${recordField("活動紀錄", entry.activities, activityItemHtml)}
      ${recordField("聯絡紀錄", entry.talks, talkItemHtml)}
      <div class="row-actions card-actions">
        <button data-action="edit" data-id="${entry.id}" class="btn-secondary">編輯</button>
        <button data-action="activities" data-id="${entry.id}" class="btn-secondary">活動紀錄</button>
        <button data-action="talks" data-id="${entry.id}" class="btn-secondary">聯絡紀錄</button>
        <button data-action="ai" data-id="${entry.id}" class="btn-secondary">AI 建議</button>
        <button data-action="trend" data-id="${entry.id}" class="btn-secondary">趨勢</button>
        ${entry._scope === "personal" ? `<button data-action="to-team" data-id="${entry.id}" class="btn-secondary">轉為${escapeHtml(teamName)}名單</button>` : ""}
        <button data-action="delete" data-id="${entry.id}" class="btn-danger">刪除</button>
      </div>
    `;
    entriesList.appendChild(card);
  });
}

// ---------- 熱度：手動調整 / AI 評估 ----------
let heatModalEntryId = null;

async function saveHeat(entryId, level, reason, source) {
  try {
    await updateDoc(entryRef(entryId), {
      heat: { level, reason: reason || "", source, assessedAt: ymd(new Date()) },
      updatedAt: serverTimestamp(),
      updatedBy: auth.currentUser?.email || null,
    });
    // AI 批次評估會一次跑很多人，那個不必每一位都記一筆流水帳
    if (source !== "ai-batch") {
      logUpdate(
        "heat",
        `把「${entryName(entryId)}」的熱度設為「${HEAT_LABELS[level]}」`,
        allEntries.find((en) => en.id === entryId),
        reason ? `理由：${reason}` : ""
      );
    }
  } catch (err) {
    alert("儲存熱度失敗：" + err.message);
  }
}

function openHeatModal(entry) {
  heatModalEntryId = entry.id;
  heatModalName.textContent = entry.name || "";
  heatModalStatus.textContent = "";
  renderHeatModal();
  heatModal.classList.remove("hidden");
}

function renderHeatModal() {
  const entry = allEntries.find((en) => en.id === heatModalEntryId);
  if (!entry) return;
  const h = heat(entry);

  heatModalCurrent.innerHTML =
    `目前顯示：<span class="metric heat-${h.level}">${h.label}</span>` +
    (h.decayed
      ? `（評估為 ${HEAT_LABELS[h.base]}，已 ${h.days} 天沒聯絡而降級）`
      : h.assessed
        ? ""
        : "（尚未評估）");

  heatOptions.innerHTML = HEAT_LABELS.map(
    (label, l) =>
      `<button type="button" class="metric heat-${l} heat-option${l === h.base ? " selected" : ""}" data-level="${l}">${label}</button>`
  ).join("");

  // 評語只在這裡顯示（卡片那行讓給做法），所以沒有評語時也要講一聲
  heatModalReason.textContent = h.reason
    ? `評語（${h.source === "manual" ? "手動" : "AI"}）：${h.reason}`
    : "還沒有評語。用下面的「AI 重新評估這一位」產生，或手動點選級別。";
}

heatOptions.addEventListener("click", async (e) => {
  const btn = e.target.closest(".heat-option");
  if (!btn || !heatModalEntryId) return;
  await saveHeat(heatModalEntryId, Number(btn.dataset.level), "手動設定", "manual");
  heatModalStatus.textContent = "已更新熱度。";
});

heatCloseBtn.addEventListener("click", () => {
  heatModal.classList.add("hidden");
  heatModalEntryId = null;
});
heatModal.addEventListener("click", (e) => {
  if (e.target === heatModal) heatCloseBtn.click();
});

// 用 AI 依「活動紀錄／聯絡紀錄的內容」評估熱度；entries 為要評估的對象
async function runHeatAssessment(entries, statusEl, btn) {
  if (entries.length === 0) {
    statusEl.textContent = "沒有需要評估的對象。";
    return;
  }
  statusEl.textContent = `AI 評估中（${entries.length} 位），請稍候...`;
  if (btn) btn.disabled = true;
  try {
    const apiKey = await getSharedApiKey();
    if (!apiKey) {
      throw new Error(
        "尚未設定共用 API Key。請管理員到 Firebase Console 的 Firestore 建立 config 集合下的 ai 文件，欄位 anthropicApiKey 填入 Key（詳見 README）。"
      );
    }
    const { forward, reverse } = buildNameMap();
    const roster = entries.map((en, i) => ({ ref: i + 1, ...maskEntry(en, forward) }));
    const result = await assessHeat(apiKey, roster);

    let updated = 0;
    // 一次評估很多人：每位各記一筆會把動態洗版，所以整批記一筆就好
    const batch = entries.length > 1;
    for (const a of result.assessments || []) {
      const target = entries[a.ref - 1];
      if (!target) continue;
      await saveHeat(target.id, a.level, unmaskNames(a.reason || "", reverse), batch ? "ai-batch" : "ai");
      updated += 1;
    }
    statusEl.textContent = updated
      ? `AI 已評估 ${updated} 位的熱度。`
      : "AI 沒有回傳可用的評估結果。";
    if (updated && batch) logUpdate("heat", `用 AI 重新評估了 ${updated} 位的熱度`);
  } catch (err) {
    statusEl.textContent = aiErrorMessage(err, "AI 評估失敗");
  } finally {
    if (btn) btn.disabled = false;
  }
}

aiHeatBtn.addEventListener("click", async () => {
  // 只評估目前看得到的人（被標籤篩選藏起來的不評估）
  const visible = allEntries.filter(matchesTagFilter);
  if (visible.length === 0) {
    alert("目前沒有可以評估的對象。");
    return;
  }
  // 會把每個人的紀錄都送去給 AI，跑起來要一點時間也要花錢，先問過再說
  if (
    !confirm(
      `要用 AI 重新評估這 ${visible.length} 位的成全熱度嗎？\n\n` +
        "系統會把他們的活動紀錄與聯絡紀錄（去識別化後）送給 AI 判斷，人數多的話要等一下子。\n" +
        "已經手動設定過熱度的人也會被重新評估。"
    )
  ) {
    return;
  }
  // 沒有獨立的狀態列，就借按鈕本身顯示進度，結束後再恢復原本文字
  const statusEl = {
    set textContent(v) {
      aiHeatBtn.textContent = v;
    },
  };
  await runHeatAssessment(visible, statusEl, aiHeatBtn);
  setTimeout(() => {
    aiHeatBtn.textContent = "AI 評估熱度";
  }, 4000);
});

heatAiOneBtn.addEventListener("click", async () => {
  const entry = allEntries.find((en) => en.id === heatModalEntryId);
  if (!entry) return;
  await runHeatAssessment([entry], heatModalStatus, heatAiOneBtn);
  renderHeatModal();
});

// ---------- 熱度模式：一人一張小卡，用顏色呈現熱度與參與度（手機也好按） ----------
function renderHeatList(entries, canReorder = false) {
  const legend = `
    <div class="compact-legend">
      <span>成全熱度（談話離下一階段多近，每週沒聯絡降一級）：</span>
      ${HEAT_LABELS.map((label, l) => `<span class="metric heat-${l}">${label}</span>`).join("")}
      <span class="legend-sep" title="${escapeHtml(PARTICIPATION_RULE)}">參與度（近兩週參加的場次）：</span>
      ${["無", "低", "中", "高"]
        .map((label, l) => `<span class="metric part-${l}">${label}</span>`)
        .join("")}
      <span class="legend-sep" title="${escapeHtml(INTERACTION_RULE)}">互動度（近兩週有互動的天數）：</span>
      ${[
        { label: "無", rule: "0 天" },
        { label: "低", rule: "1 天" },
        { label: "中", rule: `${INTERACTION_MID_DAYS}–${INTERACTION_HIGH_DAYS - 1} 天` },
        { label: "高", rule: `${INTERACTION_HIGH_DAYS} 天以上` },
      ]
        .map(
          (x, l) =>
            `<span class="metric act-${l}">${x.label}</span><span class="legend-rule">${x.rule}</span>`
        )
        .join("")}
    </div>`;

  const cards = entries
    .map((entry) => {
      const p = participation(entry);
      const x = interaction(entry);
      const h = heat(entry);
      const lastTouch =
        h.days === null ? "尚無紀錄" : h.days === 0 ? "今天" : `${h.days} 天前`;
      const partClass = p.level === null ? "part-na" : `part-${p.level}`;
      // 熱度的升降用圓圈旁的三角形表示；評語留在「熱度」視窗裡，
      // 卡片這行放策略與做法（工具列可以各自關掉，只想看指標時就不會被文字塞滿）。
      const trend = heatTrend(entry, h);
      // 策略與做法各自一行（本來是用換行字元串起來，一碰到 CSS 不是 pre-wrap
      // 就被接成同一行，兩段話黏在一起看不出哪裡是哪裡）
      const note = [
        showStrategy && entry.strategy ? ["策略", entry.strategy] : null,
        showMethod && entry.method ? ["做法", entry.method] : null,
      ]
        .filter(Boolean)
        .map(
          ([label, text]) =>
            `<div class="heat-note-line"><span class="heat-note-label">${label}</span>${escapeHtml(text)}</div>`
        )
        .join("");
      const staleClass = h.days !== null && h.days >= HEAT_DECAY_DAYS ? " is-stale" : "";
      return `
        <div class="heat-card${canReorder ? " draggable" : ""}" data-id="${entry.id}"${canReorder ? " draggable=\"true\"" : ""}>
          <div class="heat-card-main">
            <span class="metric heat-${h.level} heat-badge">${h.label}</span>
            ${
              trend
                ? `<span class="heat-trend is-${trend.dir}" title="${escapeHtml(trend.tip)}">${trend.mark}</span>`
                : ""
            }
            <div class="heat-card-info">
              <div class="heat-card-name">
                ${escapeHtml(entry.name)}
                ${entry._scope === "personal" ? `<span class="scope-badge">個人</span>` : ""}
                ${
                  entry.gender
                    ? `<span class="gender-badge ${entry.gender === "坤" ? "gender-kun" : "gender-qian"}">${escapeHtml(entry.gender)}</span>`
                    : ""
                }
              </div>
              <div class="heat-card-meta">
                ${entry.status ? `<span>${escapeHtml(entry.status)}</span>` : ""}
                <span class="metric ${partClass}" title="${escapeHtml(p.text)}">參與 ${p.label}</span>
                <span class="metric act-${x.level}" title="${escapeHtml(x.text)}">互動 ${x.label}</span>
                <span class="last-touch${staleClass}" title="最近一次活動紀錄、聯絡紀錄，或班務系統上有到的上課紀錄">${lastTouch}</span>
              </div>
            </div>
          </div>
          ${upcomingHtml(entry)}
          ${note ? `<div class="heat-card-note">${note}</div>` : ""}
          <div class="heat-card-actions">
            <button data-action="activities" data-id="${entry.id}" class="btn-secondary">活動紀錄</button>
            <button data-action="talks" data-id="${entry.id}" class="btn-secondary">聯絡紀錄</button>
            <button data-action="heat" data-id="${entry.id}" class="btn-secondary">熱度</button>
            <button data-action="trend" data-id="${entry.id}" class="btn-secondary">趨勢</button>
            <button data-action="edit" data-id="${entry.id}" class="btn-secondary">編輯</button>
          </div>
        </div>`;
    })
    .join("");

  entriesList.innerHTML = legend + `<div class="heat-list">${cards}</div>`;
}

// 個人名單轉為團隊名單：沿用同一個文件 ID 搬到 entries 集合，
// 這樣活動邀約名單裡記的 entryId 才不會失效。
async function transferToTeam(entry) {
  const { id, _scope, _col, ownerUid, ...data } = entry;
  try {
    const teamData = {
      ...data,
      roleRank: Number(data.roleRank) || 0, // 個人名單轉過來的一律是非組員
      transferredBy: auth.currentUser?.email || null,
      updatedAt: serverTimestamp(),
      updatedBy: auth.currentUser?.email || null,
    };
    await setDoc(unitDoc(ENTRIES_COLLECTION, id), teamData);
    await deleteDoc(unitDoc(PERSONAL_COLLECTION, id));
    await writeRosterIndex(id, teamData);
  } catch (err) {
    alert("轉移失敗：" + err.message);
  }
}

// ---------- 拖曳排序（只有「自訂順序」才拖得動） ----------
// 兩種檢視模式的卡片都拖得動，所以選擇器兩種都認。
const DRAG_CARDS = ".person-card, .heat-card";
let dragId = null;

entriesList.addEventListener("dragstart", (e) => {
  const card = e.target.closest(DRAG_CARDS);
  if (!card || !card.draggable) return;
  dragId = card.dataset.id;
  card.classList.add("dragging");
});

entriesList.addEventListener("dragend", async (e) => {
  const card = e.target.closest(DRAG_CARDS);
  card?.classList.remove("dragging");
  if (!dragId) return;
  dragId = null;
  await persistOrderFromDom();
});

entriesList.addEventListener("dragover", (e) => {
  if (!dragId) return;
  const target = e.target.closest(DRAG_CARDS);
  const dragging = entriesList.querySelector(".dragging");
  if (!target || !dragging || target === dragging) return;
  // 熱度模式的卡片包在 .heat-list 裡，詳細模式直接掛在 entriesList 底下，
  // 所以插回去的位置要看拖曳中那張自己的父層
  if (target.parentElement !== dragging.parentElement) return;
  e.preventDefault();
  const box = target.getBoundingClientRect();
  // 同一列用左右中線判斷、跨列用上下中線
  const sameRow = e.clientY >= box.top && e.clientY <= box.bottom;
  const before = sameRow
    ? e.clientX < box.left + box.width / 2
    : e.clientY < box.top + box.height / 2;
  target.parentElement.insertBefore(dragging, before ? target : target.nextSibling);
});

// 依目前 DOM 卡片順序，把 order 寫回有變動的名單。
// 畫面上可能只是名單的一部分（搜尋、標籤、聯絡人…都會篩掉人），
// 這時被篩掉的那些要留在原來的位置：照整份名單走一遍，
// 遇到「畫面上有的」那幾格就依畫面順序填回去，其餘原封不動。
async function persistOrderFromDom() {
  const domIds = [...entriesList.querySelectorAll(DRAG_CARDS)].map((c) => c.dataset.id);
  const visible = new Set(domIds);
  let next = 0;
  const fullOrder = allEntries.map((en) => (visible.has(en.id) ? domIds[next++] : en.id));

  const updates = [];
  fullOrder.forEach((id, index) => {
    const entry = allEntries.find((en) => en.id === id);
    if (entry && entry.order !== index) {
      updates.push(updateDoc(entryRef(id), { order: index }));
    }
  });
  try {
    await Promise.all(updates);
  } catch (err) {
    alert("排序儲存失敗：" + err.message);
  }
}

// 相容舊資料：以前欄位叫 channel，現在叫 background
function getBackground(entry) {
  return entry.background ?? entry.channel ?? "";
}

// ===== 去識別化：可還原的代號對應 =====
// 送給 AI 前，把名單上出現的姓名/聯絡人換成中性代號（代號1、代號2…），完全看不出是誰；
// AI 回覆後，再依同一份對照表把代號換回真名顯示。系統畫面與資料庫永遠保留真名。
//
// buildNameMap 依目前名單建立兩份對照表：
//   forward：真名/簡稱 → 代號（送 AI 前用，同一人的各種寫法都對到同一個代號）
//   reverse：代號 → 完整姓名（AI 回覆後還原用，一律還原成完整姓名）
// 背景、備註等自由文字裡提到名單上的人時，也會靠這份對照表一併換成代號。
function buildNameMap() {
  const forward = new Map();
  const reverse = new Map();
  let counter = 0;

  const register = (raw) => {
    const full = (raw || "").trim();
    if (!full || forward.has(full)) return;
    counter += 1;
    const pseudo = `代號${counter}`;
    forward.set(full, pseudo);
    reverse.set(pseudo, full); // 還原時用完整姓名

    // 含分隔符號的視為多人欄位（例：「張三、李四」），不推導簡稱，交給下面逐一拆開處理
    if (/[、,，/／;；\s]/.test(full)) return;

    // 簡稱：背景常只寫名字不寫姓（王小明 → 小明、歐陽小明 → 小明），
    // 三個字以上才推導，兩個字的名字去掉姓只剩一個字，會誤蓋到一般用字。
    const chars = [...full];
    if (chars.length >= 3) {
      const given = chars.slice(-2).join("");
      if (!forward.has(given)) forward.set(given, pseudo);
    }
  };

  // 一個欄位可能寫了多個名字（例：聯絡人「張三、李四」），整串與拆開的每個名字都要建立對應
  const registerField = (raw) => {
    const value = (raw || "").trim();
    if (!value) return;
    register(value);
    value
      .split(/[、,，/／;；\s]+/)
      .map((part) => part.trim())
      .filter((part) => part.length >= 2 && part !== value)
      .forEach(register);
  };

  allEntries.forEach((entry) => {
    registerField(entry.name);
    registerField(entry.contact);
    (entry.contacts || []).forEach(registerField);
  });
  return { forward, reverse };
}

// 真名 → 代號。先換較長的名字，避免「王」誤蓋到「王小明」的一部分。
function maskNames(text, forward) {
  if (!text) return text;
  const pairs = [...forward.entries()].sort((a, b) => b[0].length - a[0].length);
  let result = text;
  for (const [real, pseudo] of pairs) result = result.split(real).join(pseudo);
  return result;
}

// 代號 → 完整姓名。先換較長的代號（代號12 先於 代號1），避免前綴誤蓋。
function unmaskNames(text, reverse) {
  if (!text) return text;
  const pairs = [...reverse.entries()].sort((a, b) => b[0].length - a[0].length);
  let result = text;
  for (const [pseudo, real] of pairs) result = result.split(pseudo).join(real);
  return result;
}

// 把單一對象的所有文字欄位做代號替換（送 AI 前用）
function maskEntry(entry, forward) {
  return {
    name: maskNames(entry.name, forward),
    gender: entry.gender,
    department: maskNames(entry.department, forward),
    tags: (entry.tags || []).map((t) => maskNames(t, forward)),
    background: maskNames(getBackground(entry), forward),
    contact: maskNames(entry.contact, forward),
    contacts: (entry.contacts || []).map((c) => maskNames(c, forward)),
    status: entry.status,
    strategy: maskNames(entry.strategy, forward),
    method: maskNames(entry.method, forward),
    activities: (entry.activities || []).map((a) => ({
      ...a,
      activity: maskNames(a.activity, forward),
      reaction: maskNames(a.reaction, forward),
    })),
    talks: (entry.talks || []).map((t) => ({
      ...t,
      content: maskNames(t.content, forward),
    })),
  };
}

// 近期活動送 AI 前也做代號替換（活動名稱可能提到名單上的人）
function maskedUpcomingEvents(forward) {
  return upcomingEvents().map((ev) => ({
    name: maskNames(ev.name, forward),
    date: ev.date,
    endDate: ev.endDate,
    type: ev.type,
    // 邀約名單也用代號，AI 才知道誰已答應/婉拒，不會重複推薦
    invites: (ev.invites || [])
      .map((inv) => ({
        name: maskNames(entryName(inv.entryId), forward),
        status: inv.status,
        note: maskNames(inv.note || "", forward),
      }))
      .filter((inv) => inv.name),
  }));
}

// 紀錄一律新到舊排序；沒填日期的排最後（無從判斷時間，放後面比較不會誤導）
function sortByDateDesc(records) {
  return [...(records || [])].sort((a, b) => (b.date || "").localeCompare(a.date || ""));
}

// 單筆活動紀錄：「日期 活動：反應」
function activityItemHtml(a) {
  const act = escapeHtml(a.activity);
  const reaction = escapeHtml(a.reaction);
  const date = a.date ? `<span class="act-date">${escapeHtml(a.date)}</span> ` : "";
  const body = reaction ? `${act}：${reaction}` : act;
  return `<div class="act-item">${date}${body}</div>`;
}

// 單筆聯絡紀錄：「日期 內容」
function talkItemHtml(t) {
  const date = t.date ? `<span class="act-date">${escapeHtml(t.date)}</span> ` : "";
  return `<div class="act-item">${date}${escapeHtml(t.content)}</div>`;
}

function escapeHtml(value) {
  if (!value) return "";
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

searchInput.addEventListener("input", renderEntries);
// 成全狀況、團隊／個人名單的篩選，趨勢圖也要跟著換一批人
function onRosterFilterChange() {
  renderEntries();
  renderStrategyPeople(); // 成全策略那頁的名單也吃同一組篩選
  if (pageMode === "trend") {
    clearTrendFilter();
    renderTrendCharts();
    if (personTrendEntryId) renderPersonTrend();
  }
}

filterStatus.addEventListener("change", onRosterFilterChange);
filterScope.addEventListener("change", onRosterFilterChange);
filterContact.addEventListener("change", onRosterFilterChange);

toggleViewBtn.addEventListener("click", () => {
  viewMode = viewMode === "detail" ? "heat" : "detail";
  toggleViewBtn.textContent = viewMode === "heat" ? "切換詳細模式" : "切換熱度模式";
  aiHeatBtn.classList.toggle("hidden", viewMode !== "heat");
  renderEntries();
});

// 策略／做法的開關：兩種模式共用，改了就記起來
toggleStrategy.addEventListener("change", () => {
  showStrategy = toggleStrategy.checked;
  saveCardFields();
  renderEntries();
});
toggleMethod.addEventListener("change", () => {
  showMethod = toggleMethod.checked;
  saveCardFields();
  renderEntries();
});
toggleActions.addEventListener("change", () => {
  showActions = toggleActions.checked;
  saveCardFields();
  renderEntries();
});
toggleUpcoming.addEventListener("change", () => {
  showUpcoming = toggleUpcoming.checked;
  saveCardFields();
  renderEntries();
});

sortSelect.addEventListener("change", () => {
  sortBy = sortSelect.value;
  saveSort();
  renderEntries();
});

// ---------- 標籤篩選（名單與趨勢分析共用） ----------
// 選起來的標籤才顯示：有選＝只留帶有其中任一標籤的人；一個都沒選＝全部顯示。
function allTagNames() {
  return [...new Set([...knownTags(), ...selectedTags])];
}

function renderTagFilter() {
  const tags = allTagNames();
  tagFilterList.innerHTML = tags.length
    ? tags
        .map((t) => {
          const on = selectedTags.has(t);
          return `<button type="button" class="tag-toggle${on ? " is-on" : ""}"
            data-tag="${escapeHtml(t)}" aria-pressed="${on}">${escapeHtml(t)}</button>`;
        })
        .join("")
    : `<span class="hint-text">名單上還沒有人被貼標籤。</span>`;
  tagFilterAll.classList.toggle("hidden", selectedTags.size === 0);
  // 只選一個標籤時兩種算法結果一樣，按鈕就先不出來佔位置
  const useful = selectedTags.size > 1;
  tagModeBtn.classList.toggle("hidden", !useful);
  const all = tagMatchMode === "all";
  tagModeBtn.textContent = all ? "全部符合（AND）" : "任一符合（OR）";
  tagModeBtn.classList.toggle("is-on", all);
  tagModeBtn.title = all
    ? "目前：選起來的標籤每一個都要有。點一下改成「任一符合」"
    : "目前：有其中任何一個標籤就算。點一下改成「全部符合」";
}

// 標籤篩選改變後，名單與趨勢圖都要重畫
function applyTagFilter() {
  renderTagFilter();
  renderEntries();
  if (pageMode === "trend") {
    clearTrendFilter();
    renderTrendCharts();
  }
}

tagFilterList.addEventListener("click", (e) => {
  const chip = e.target.closest(".tag-toggle");
  if (!chip) return;
  const tag = chip.dataset.tag;
  if (selectedTags.has(tag)) selectedTags.delete(tag);
  else selectedTags.add(tag);
  saveTagFilter();
  applyTagFilter();
});

tagFilterAll.addEventListener("click", () => {
  selectedTags.clear();
  saveTagFilter();
  applyTagFilter();
});

// 任一（OR）↔ 全部（AND）
tagModeBtn.addEventListener("click", () => {
  tagMatchMode = tagMatchMode === "all" ? "any" : "all";
  saveTagFilter();
  applyTagFilter();
});

// ---------- 活動紀錄對話框（每個人獨立新增/編輯，與新增名單表單分開） ----------
let activityModalEntryId = null;
let activityModalActivities = [];

function openActivityModal(entry) {
  activityModalEntryId = entry.id;
  activityModalActivities = sortByDateDesc(entry.activities).map((a) => ({ ...a }));
  activityModalName.textContent = entry.name || "";
  newActName.value = "";
  newActDate.value = ymd(new Date()); // 預設今天，避免沒填日期而排到最後
  newActReaction.value = "";
  renderActivityModalList();
  activityModal.classList.remove("hidden");
}

function closeActivityModal() {
  activityModal.classList.add("hidden");
  activityModalEntryId = null;
}

// 若目前開著某人的活動紀錄視窗，其他人（或自己另一分頁）更新資料時，同步刷新畫面
function refreshOpenActivityModal() {
  if (!activityModalEntryId) return;
  const entry = allEntries.find((en) => en.id === activityModalEntryId);
  if (!entry) return;
  activityModalActivities = sortByDateDesc(entry.activities).map((a) => ({ ...a }));
  renderActivityModalList();
}

function renderActivityModalList() {
  activitiesList.innerHTML = "";
  activitiesEmptyHint.classList.toggle("hidden", activityModalActivities.length > 0);

  activityModalActivities.forEach((a, index) => {
    const row = document.createElement("div");
    row.className = "activity-row";
    row.dataset.index = String(index);
    row.innerHTML = `
      <input type="text" class="act-field-name" placeholder="活動名稱" />
      <input type="date" class="act-field-date" />
      <textarea class="act-field-reaction" rows="2" placeholder="反應 / 回饋"></textarea>
      <button type="button" class="btn-secondary btn-small act-save">儲存</button>
      <button type="button" class="btn-danger btn-small act-delete">刪除</button>
    `;
    row.querySelector(".act-field-name").value = a.activity || "";
    row.querySelector(".act-field-date").value = a.date || "";
    row.querySelector(".act-field-reaction").value = a.reaction || "";
    activitiesList.appendChild(row);
  });
}

async function persistActivities() {
  try {
    await updateDoc(entryRef(activityModalEntryId), {
      activities: activityModalActivities,
      updatedAt: serverTimestamp(),
      updatedBy: auth.currentUser?.email || null,
    });
  } catch (err) {
    alert("儲存活動紀錄失敗：" + err.message);
  }
}

activitiesList.addEventListener("click", async (e) => {
  const row = e.target.closest(".activity-row");
  if (!row) return;
  const index = Number(row.dataset.index);

  if (e.target.closest(".act-save")) {
    activityModalActivities[index] = {
      activity: row.querySelector(".act-field-name").value.trim(),
      date: row.querySelector(".act-field-date").value,
      reaction: row.querySelector(".act-field-reaction").value.trim(),
    };
    // 日期可能被改過，重新排序讓它移到正確位置
    activityModalActivities = sortByDateDesc(activityModalActivities);
    renderActivityModalList();
    await persistActivities();
  } else if (e.target.closest(".act-delete")) {
    activityModalActivities.splice(index, 1);
    renderActivityModalList();
    await persistActivities();
  }
});

addActivityBtn.addEventListener("click", async () => {
  const activity = newActName.value.trim();
  if (!activity) {
    newActName.focus();
    return;
  }
  const added = { activity, date: newActDate.value, reaction: newActReaction.value.trim() };
  activityModalActivities.push(added);
  activityModalActivities = sortByDateDesc(activityModalActivities);
  newActName.value = "";
  newActDate.value = ymd(new Date());
  newActReaction.value = "";
  renderActivityModalList();
  await persistActivities();
  logUpdate(
    "activity",
    `幫「${entryName(activityModalEntryId)}」記了一筆活動紀錄：${activity}`,
    allEntries.find((en) => en.id === activityModalEntryId),
    [`${added.date} ${added.activity}`, added.reaction ? `反應：${added.reaction}` : ""]
      .filter(Boolean)
      .join("\n")
  );
});

activityCloseBtn.addEventListener("click", closeActivityModal);
activityModal.addEventListener("click", (e) => {
  if (e.target === activityModal) closeActivityModal();
});

// ---------- 聯絡紀錄對話框（每個人獨立新增/編輯） ----------
let talkModalEntryId = null;
let talkModalTalks = [];

function openTalkModal(entry) {
  talkModalEntryId = entry.id;
  talkModalTalks = sortByDateDesc(entry.talks).map((t) => ({ ...t }));
  talkModalName.textContent = entry.name || "";
  newTalkDate.value = ymd(new Date()); // 預設今天，避免沒填日期而排到最後
  newTalkContent.value = "";
  renderTalkModalList();
  talkModal.classList.remove("hidden");
}

function closeTalkModal() {
  talkModal.classList.add("hidden");
  talkModalEntryId = null;
}

// 其他人（或自己另一分頁）更新資料時，同步刷新開著的視窗
function refreshOpenTalkModal() {
  if (!talkModalEntryId) return;
  const entry = allEntries.find((en) => en.id === talkModalEntryId);
  if (!entry) return;
  talkModalTalks = sortByDateDesc(entry.talks).map((t) => ({ ...t }));
  renderTalkModalList();
}

function renderTalkModalList() {
  talksList.innerHTML = "";
  talksEmptyHint.classList.toggle("hidden", talkModalTalks.length > 0);

  talkModalTalks.forEach((t, index) => {
    const row = document.createElement("div");
    row.className = "talk-row";
    row.dataset.index = String(index);
    row.innerHTML = `
      <input type="date" class="talk-field-date" />
      <textarea class="talk-field-content" rows="2" placeholder="聊了什麼、對方的反應"></textarea>
      <button type="button" class="btn-secondary btn-small talk-save">儲存</button>
      <button type="button" class="btn-danger btn-small talk-delete">刪除</button>
    `;
    row.querySelector(".talk-field-date").value = t.date || "";
    row.querySelector(".talk-field-content").value = t.content || "";
    talksList.appendChild(row);
  });
}

async function persistTalks() {
  try {
    await updateDoc(entryRef(talkModalEntryId), {
      talks: talkModalTalks,
      updatedAt: serverTimestamp(),
      updatedBy: auth.currentUser?.email || null,
    });
  } catch (err) {
    alert("儲存聯絡紀錄失敗：" + err.message);
  }
}

talksList.addEventListener("click", async (e) => {
  const row = e.target.closest(".talk-row");
  if (!row) return;
  const index = Number(row.dataset.index);

  if (e.target.closest(".talk-save")) {
    talkModalTalks[index] = {
      date: row.querySelector(".talk-field-date").value,
      content: row.querySelector(".talk-field-content").value.trim(),
    };
    // 日期可能被改過，重新排序讓它移到正確位置
    talkModalTalks = sortByDateDesc(talkModalTalks);
    renderTalkModalList();
    await persistTalks();
  } else if (e.target.closest(".talk-delete")) {
    talkModalTalks.splice(index, 1);
    renderTalkModalList();
    await persistTalks();
  }
});

addTalkBtn.addEventListener("click", async () => {
  const content = newTalkContent.value.trim();
  if (!content) {
    newTalkContent.focus();
    return;
  }
  const date = newTalkDate.value;
  talkModalTalks.push({ date, content });
  talkModalTalks = sortByDateDesc(talkModalTalks);
  newTalkDate.value = ymd(new Date());
  newTalkContent.value = "";
  renderTalkModalList();
  await persistTalks();
  logUpdate(
    "talk",
    `更新了「${entryName(talkModalEntryId)}」的聯絡近況`,
    allEntries.find((en) => en.id === talkModalEntryId),
    `${date}\n${content}`
  );
});

talkCloseBtn.addEventListener("click", closeTalkModal);
talkModal.addEventListener("click", (e) => {
  if (e.target === talkModal) closeTalkModal();
});

// ---------- 趨勢分析 ----------
// 三個指標都是從紀錄推算出來的，所以可以把「今天」換成過去某一天重算一次，
// 不需要另外存歷史資料；補登舊紀錄之後，過去的趨勢也會跟著修正。
const TREND_METRICS = [
  {
    key: "spirit",
    title: "道氣",
    labels: SPIRIT_LABELS, // 弱 普 佳 強
    note: SPIRIT_RULE,
    // 圖例上每一級是什麼意思——只看「熱」「強」猜不出來
    levelNotes: [
      "0 分：熱度、參與、互動都掛零",
      "1–46 分：只有零星的進展",
      "47–72 分：穩定有進展",
      "73 分以上：熱度與出席都好",
    ],
    compute: (entry, period) => spiritIn(entry, period).level,
    score: (entry, period) => spiritIn(entry, period).score,
  },
  {
    key: "heat",
    title: "成全熱度",
    labels: HEAT_LABELS, // 冷 涼 溫 熱
    note: "熱度＝從談話內容看，他離下一階段（求道／法會／研究班）有多近。由 AI 或手動評估，每過 7 天沒有互動自動降一級。",
    levelNotes: [
      "還沒評估，或久沒互動而降下來",
      "只有一般寒暄",
      "聊到下一階段，反應普通",
      "聊到下一階段且對方正面回應",
    ],
    compute: (entry, period) => heatIn(entry, period).level,
  },
  {
    key: "act",
    title: "互動度",
    labels: ["無", "低", "中", "高"],
    note: "互動度＝這段期間有幾天跟他有互動（活動紀錄或聯絡紀錄），同一天多筆只算一天。",
    levelNotes: [
      "這段期間完全沒有互動",
      "有互動，但不到每週一天",
      "平均每週約一天",
      "平均每週兩天以上",
    ],
    compute: (entry, period) => interactionIn(entry, period).level,
  },
  {
    key: "part",
    title: "參與度",
    labels: ["無", "低", "中", "高"],
    note: "參與度＝他參加了幾場活動（換算成兩週的場次，週／月／年才比得起來）。",
    levelNotes: ["一場都沒參加", "兩週約 1 場", "兩週約 2 場", "兩週 3 場以上"],
    compute: (entry, period) => participationIn(entry, period).level,
  },
];

// 看多久、以及一格代表多久：
//   近一週 → 前七天到今天，一天一格（7 格）
//   近一月 → 最近四週，一週一格（4 格）
//   近一年 → 最近十二個月，一個月一格（12 格）
// 每一格都是「那一段期間內」，不是某一天的快照。
const dayStart = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0);
const dayEnd = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999);
const shiftDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const md = (d) => `${d.getMonth() + 1}/${d.getDate()}`;

const TREND_UNITS = {
  week: {
    points: 7,
    // i = 0 是今天，往回數
    bucket: (today, i) => {
      const day = shiftDays(today, -i);
      return { start: dayStart(day), end: dayEnd(day), label: md(day) };
    },
  },
  month: {
    points: 4,
    bucket: (today, i) => {
      const end = shiftDays(today, -i * 7);
      const start = shiftDays(end, -6);
      return { start: dayStart(start), end: dayEnd(end), label: md(start) };
    },
  },
  year: {
    points: 12,
    bucket: (today, i) => {
      const start = new Date(today.getFullYear(), today.getMonth() - i, 1);
      const end = new Date(start.getFullYear(), start.getMonth() + 1, 0, 23, 59, 59, 999);
      return { start, end, label: `${start.getFullYear() % 100}/${start.getMonth() + 1}` };
    },
  },
};

// 每一格（由舊到新）。最後一格切到今天為止，還沒過完的日子不算進去。
function trendPeriods() {
  const unit = TREND_UNITS[trendUnit.value] || TREND_UNITS.week;
  return periodsForUnit(unit);
}

function periodsForUnit(unit) {
  const now = new Date();
  const today = dayEnd(now);
  const periods = [];
  for (let i = unit.points - 1; i >= 0; i -= 1) {
    const p = unit.bucket(now, i);
    periods.push({ ...p, end: p.end > today ? today : p.end });
  }
  return { periods, unit };
}

let trendSnapshots = []; // [{ date, label, buckets: { heat: [[id...] x4], act: …, part: … } }]
let trendSelection = null; // { metricKey, level, index }
let trendFilterIds = null; // 點了圖表之後，名單卡只顯示這些 id

// 統計範圍跟名單卡完全一致：標籤、團隊／個人名單、成全狀況都吃得到。
// （檢視身分不用在這裡處理——它是在訂閱時就用 roleRank 過濾，allEntries 本來就只有看得到的人。）
function trendEntries() {
  const scopeVal = filterScope.value;
  const statusVal = filterStatus.value;
  return allEntries.filter(
    (en) =>
      matchesTagFilter(en) &&
      (!scopeVal || (en._scope || "team") === scopeVal) &&
      (!statusVal || en.status === statusVal)
  );
}

function buildTrendData() {
  const entries = trendEntries();
  const { periods } = trendPeriods();

  trendSnapshots = periods.map((period) => {
    const buckets = {};
    let spiritTotal = 0;
    TREND_METRICS.forEach((m) => {
      buckets[m.key] = [[], [], [], []];
      entries.forEach((en) => {
        const level = m.compute(en, period);
        // 參與度在「那段期間完全沒有活動」時是 null，歸到「無」那一格
        buckets[m.key][level === null ? 0 : level].push(en.id);
      });
    });
    entries.forEach((en) => {
      spiritTotal += spiritIn(en, period).score;
    });
    return {
      period,
      date: period.end,
      label: period.label,
      buckets,
      avgSpirit: entries.length ? Math.round(spiritTotal / entries.length) : 0,
    };
  });
}

function renderTrendCharts() {
  buildTrendData();
  const total = trendEntries().length;
  if (total === 0) {
    trendCharts.innerHTML = `<p class="hint-text">沒有符合的對象，可以調整上面的標籤篩選。</p>`;
    return;
  }
  trendCharts.innerHTML = TREND_METRICS.map((m) => renderTrendChart(m, total)).join("");
  highlightTrendSelection();
}

function renderTrendChart(metric, total) {
  const n = trendSnapshots.length;
  const W = 720;
  const H = 200;
  const padL = 34;
  const padR = 8;
  const padT = 10;
  const padB = 26;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const slot = plotW / n;
  const barW = Math.max(6, Math.min(38, slot * 0.68));
  // y 軸最高就是總人數（堆疊起來一定等於總人數），刻度取 0 / 一半 / 全部
  const yOf = (count) => padT + plotH - (count / total) * plotH;

  const grid = [0, Math.round(total / 2), total]
    .map(
      (v) => `
        <line x1="${padL}" y1="${yOf(v)}" x2="${W - padR}" y2="${yOf(v)}" class="trend-grid" />
        <text x="${padL - 6}" y="${yOf(v) + 4}" class="trend-axis" text-anchor="end">${v}</text>`
    )
    .join("");

  const bars = trendSnapshots
    .map((snap, i) => {
      const x = padL + slot * i + (slot - barW) / 2;
      let y = padT + plotH;
      // 由下往上堆：無/冷 在最下面
      return metric.labels
        .map((label, level) => {
          const count = snap.buckets[metric.key][level].length;
          if (count === 0) return "";
          const h = (count / total) * plotH;
          y -= h;
          return `<rect class="trend-bar bar-${metric.key}-${level}" x="${x.toFixed(1)}" y="${y.toFixed(1)}"
            width="${barW.toFixed(1)}" height="${h.toFixed(1)}"
            data-metric="${metric.key}" data-level="${level}" data-index="${i}"
            role="button" tabindex="0"><title>${snap.label} ${label} ${count} 人</title></rect>`;
        })
        .join("");
    })
    .join("");

  // x 軸標籤太多會擠在一起，超過 9 個就隔一個標一次
  const everyOther = n > 9 ? 2 : 1;
  const xLabels = trendSnapshots
    .map((snap, i) =>
      i % everyOther === 0
        ? `<text x="${(padL + slot * i + slot / 2).toFixed(1)}" y="${H - 8}" class="trend-axis" text-anchor="middle">${snap.label}</text>`
        : ""
    )
    .join("");

  const legend = metric.labels
    .map(
      (label, level) =>
        `<button type="button" class="trend-legend-item" data-metric="${metric.key}" data-level="${level}" data-index="${n - 1}"
           title="${escapeHtml(`${label}＝${metric.levelNotes?.[level] || ""}（點一下只看這一群）`)}">
           <span class="trend-swatch bar-${metric.key}-${level}"></span>${label}
         </button>`
    )
    .join("");

  // 光看「熱」「強」不知道是什麼意思，所以把每一級的定義直接寫在圖例下面
  // （手機沒有 hover，只放 title 等於沒解釋）
  const legendNotes = (metric.levelNotes || [])
    .map(
      (text, level) =>
        `<span class="trend-legend-note"><span class="trend-swatch bar-${metric.key}-${level}"></span>${escapeHtml(metric.labels[level])}＝${escapeHtml(text)}</span>`
    )
    .join("");

  // 道氣多報一個平均分數，看整體氣氛的升降
  const extra =
    metric.key === "spirit"
      ? `　平均 ${trendSnapshots[n - 1]?.avgSpirit ?? 0} 分`
      : "";

  return `
    <div class="trend-chart" data-metric="${metric.key}">
      <div class="trend-chart-head">
        <span class="field-label" ${metric.note ? `title="${escapeHtml(metric.note)}"` : ""}>${metric.title}</span>
        <span class="hint-text">y 軸＝人數（共 ${total} 人）${extra}</span>
      </div>
      <svg viewBox="0 0 ${W} ${H}" class="trend-svg">
        ${grid}${bars}${xLabels}
      </svg>
      <div class="trend-legend">${legend}</div>
      <div class="trend-legend-notes">${legendNotes}</div>
    </div>`;
}

function highlightTrendSelection() {
  trendCharts.querySelectorAll(".trend-bar").forEach((rect) => {
    const on =
      trendSelection &&
      rect.dataset.metric === trendSelection.metricKey &&
      Number(rect.dataset.level) === trendSelection.level &&
      Number(rect.dataset.index) === trendSelection.index;
    rect.classList.toggle("is-selected", !!on);
  });
}

// 點圖表＝把下面的名單卡篩成那一群人（名單卡本身就是「那個分類的名單」）
function selectTrendBucket(metricKey, level, index) {
  const snap = trendSnapshots[index];
  const metric = TREND_METRICS.find((m) => m.key === metricKey);
  if (!snap || !metric) return;
  trendSelection = { metricKey, level, index };
  highlightTrendSelection();

  const ids = snap.buckets[metricKey][level];
  trendFilterIds = new Set(ids);
  trendFilterLabel.textContent = `只顯示：${metric.title}「${metric.labels[level]}」 · ${periodText(snap.period)} · ${ids.length} 人`;
  trendFilterBar.classList.remove("hidden");
  renderEntries();
}

// 期間顯示成「8/3–8/9」這種區間，提醒這是一整段而不是某一天
function periodText(period) {
  if (!period) return "";
  const f = (d) => `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
  return `${f(period.start)}–${f(period.end)}`;
}

function clearTrendFilter() {
  trendSelection = null;
  trendFilterIds = null;
  trendFilterBar.classList.add("hidden");
  highlightTrendSelection();
  renderEntries();
}

// ---------- 單人分析：一個人自己的四條指標曲線 ----------
const PERSON_SERIES = [
  { key: "spirit", title: "道氣", color: "#7c4dff" },
  { key: "heat", title: "熱度", color: "#dc2626" },
  { key: "act", title: "互動度", color: "#1f6a99" },
  { key: "part", title: "參與度", color: "#1e8a4c" },
];

let personTrendEntryId = null; // 目前在看誰的趨勢
let personTrendRecords = []; // 每一格的活動／聯絡紀錄（點註記圖示時要展開）
let trendPersonPeriods = [];

function showPersonTrend(entryId) {
  personTrendEntryId = entryId;
  renderPersonTrend();
  trendPersonPanel.classList.remove("hidden");
  trendPersonPanel.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function renderPersonTrend() {
  const entry = allEntries.find((e) => e.id === personTrendEntryId);
  if (!entry) return;
  // 單人趨勢有自己的週／月／年，跟上面的整體圖表分開看
  const unit = TREND_UNITS[trendPersonUnit.value] || TREND_UNITS.week;
  const { periods } = periodsForUnit(unit);

  const levelText = ["無", "低", "中", "高"];
  const series = PERSON_SERIES.map((s) => {
    const metric = TREND_METRICS.find((m) => m.key === s.key);
    return {
      ...s,
      // 圖例要解釋這條線是什麼（滑上去看完整算法），以及各級的意思
      levels: (metric.levelNotes || [])
        .map((t, l) => `${metric.labels[l]}＝${t}`)
        .join("／"),
      note: metric.note || "",
      // 道氣走右邊的 0–100 分刻度，其餘三條走左邊的 0–3 級刻度
      values: periods.map((p) =>
        s.key === "spirit" ? (spiritIn(entry, p).score / 100) * 3 : metric.compute(entry, p) ?? 0
      ),
      // 滑鼠移到點上要看得到實際數值
      tips: periods.map((p) => {
        if (s.key === "spirit") return `${p.label} 道氣 ${spiritIn(entry, p).score} 分`;
        const lv = metric.compute(entry, p);
        const label =
          s.key === "heat" ? HEAT_LABELS[lv ?? 0] : lv === null ? "—" : levelText[lv];
        return `${p.label} ${s.title} ${label}`;
      }),
    };
  });

  // 每一段期間有沒有留下紀錄；標記畫在 x 軸文字上方，點了看細節
  personTrendRecords = periods.map((p) => recordsIn(entry, p));
  const marks = personTrendRecords.map((r) => ({
    has: r.acts.length + r.talks.length > 0,
    count: r.acts.length + r.talks.length,
  }));

  trendPersonTitle.textContent = `${entry.name}${entry.department ? `（${entry.department}）` : ""}的趨勢`;
  trendPersonPeriods = periods;
  trendPersonRecords.classList.add("hidden");
  trendPersonChart.innerHTML = renderPersonChart(
    series,
    periods.map((p) => p.label),
    marks
  );

  const now = {
    spirit: spirit(entry),
    heat: heat(entry),
    act: interaction(entry),
    part: participation(entry),
  };
  trendPersonNow.innerHTML = `
    <span class="metric spirit-${now.spirit.level}" title="${escapeHtml(now.spirit.text)}">道氣 ${now.spirit.score} 分</span>
    <span class="metric heat-${now.heat.level}">熱度 ${now.heat.label}</span>
    <span class="metric act-${now.act.level}" title="${escapeHtml(now.act.text)}">互動 ${now.act.label}</span>
    <span class="metric ${now.part.level === null ? "part-na" : `part-${now.part.level}`}" title="${escapeHtml(now.part.text)}">參與 ${now.part.label}</span>`;
}

function renderPersonChart(series, labels, marks = []) {
  const n = labels.length;
  // 手機把畫布縮到跟螢幕差不多寬，SVG 才不會整張被縮小、
  // 連帶讓文字與註記變得又小又難點。
  const narrow = window.innerWidth < 640;
  const W = narrow ? 380 : 720;
  const H = narrow ? 260 : 230;
  const padL = 26;
  const padR = 34; // 右邊留給道氣的分數刻度
  const padT = 12;
  const padB = narrow ? 58 : 46; // 下面留給「註記 + 日期」兩層，才不會疊在一起
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const xOf = (i) => padL + (n === 1 ? plotW / 2 : (plotW * i) / (n - 1));
  const yOf = (v) => padT + plotH - (v / 3) * plotH;

  // 左：0–3 級（熱度／互動度／參與度）　右：0–100 分（道氣）
  const grid = [0, 1, 2, 3]
    .map(
      (v) => `
        <line x1="${padL}" y1="${yOf(v)}" x2="${W - padR}" y2="${yOf(v)}" class="trend-grid" />
        <text x="${padL - 6}" y="${yOf(v) + 4}" class="trend-axis" text-anchor="end">${v}</text>
        <text x="${W - padR + 6}" y="${yOf(v) + 4}" class="trend-axis trend-axis-right" text-anchor="start">${Math.round((v / 3) * 100)}</text>`
    )
    .join("");

  const axisTitles = `
    <text x="${padL - 6}" y="${padT - 1}" class="trend-axis" text-anchor="end">級</text>
    <text x="${W - padR + 6}" y="${padT - 1}" class="trend-axis trend-axis-right" text-anchor="start">分</text>`;

  const lines = series
    .map((s) => {
      const points = s.values.map((v, i) => `${xOf(i).toFixed(1)},${yOf(v).toFixed(1)}`).join(" ");
      const dots = s.values
        .map(
          (v, i) => `
          <circle class="trend-dot" cx="${xOf(i).toFixed(1)}" cy="${yOf(v).toFixed(1)}" r="3" fill="${s.color}">
            <title>${escapeHtml(s.tips?.[i] || "")}</title>
          </circle>`
        )
        .join("");
      return `<polyline points="${points}" fill="none" stroke="${s.color}" stroke-width="2"
        stroke-linejoin="round" stroke-linecap="round" />${dots}`;
    })
    .join("");

  const everyOther = n > 9 ? 2 : 1;
  const labelY = H - 8;
  const xLabels = labels
    .map((label, i) =>
      i % everyOther === 0
        ? `<text x="${xOf(i).toFixed(1)}" y="${labelY}" class="trend-axis" text-anchor="middle">${label}</text>`
        : ""
    )
    .join("");

  // 註記圖示畫在日期文字的上方一層，不會互相蓋到；點下去看那段期間的紀錄。
  // 圖示本身在手機上很小，所以另外鋪一塊透明的方塊當觸控範圍（含日期那一行）。
  const markY = labelY - (narrow ? 22 : 15);
  const hitW = Math.max(narrow ? 34 : 28, plotW / Math.max(1, n));
  const hitH = narrow ? 46 : 30;
  const markers = marks
    .map((m, i) =>
      m && m.has
        ? `<g class="trend-mark" data-index="${i}">
             <title>有 ${m.count} 筆紀錄，點一下看內容</title>
             <rect class="trend-mark-hit" x="${(xOf(i) - hitW / 2).toFixed(1)}" y="${(markY - hitH * 0.6).toFixed(1)}"
               width="${hitW.toFixed(1)}" height="${hitH}" rx="6" />
             <text class="trend-mark-icon" x="${xOf(i).toFixed(1)}" y="${markY}" text-anchor="middle">📝</text>
           </g>`
        : ""
    )
    .join("");

  const legend = series
    .map(
      (s) =>
        `<span class="trend-legend-item" title="${escapeHtml(s.note || "")}"><span class="trend-swatch" style="background:${s.color}"></span>${s.title}</span>`
    )
    .join("");

  // 跟整體圖表一樣，把每條線的意思與分級寫出來，不然只看顏色不知道高低代表什麼
  const legendNotes = series
    .map(
      (s) =>
        `<span class="trend-legend-note"><span class="trend-swatch" style="background:${s.color}"></span>${escapeHtml(s.title)}：${escapeHtml(s.levels || "")}</span>`
    )
    .join("");

  return `
    <svg viewBox="0 0 ${W} ${H}" class="trend-svg">${grid}${axisTitles}${lines}${markers}${xLabels}</svg>
    <div class="trend-legend">
      ${legend}
      <span class="trend-legend-item">📝 有紀錄（點日期上的圖示看內容）</span>
      <span class="hint-text">左軸＝級（0–3），右軸＝道氣分數（0–100）。</span>
    </div>
    <div class="trend-legend-notes">${legendNotes}</div>`;
}

// 點日期上的註記圖示 → 展開那一格的活動／聯絡紀錄
trendPersonChart.addEventListener("click", (e) => {
  const mark = e.target.closest(".trend-mark");
  if (!mark) return;
  const i = Number(mark.dataset.index);
  const rec = personTrendRecords[i];
  const period = trendPersonPeriods[i];
  if (!rec || !period) return;

  const item = (icon, text) => `<div class="trend-record-item">${icon} ${escapeHtml(text)}</div>`;
  const acts = rec.acts.map((a) =>
    item("🎪", `${a.date} ${a.activity || "（未填活動名稱）"}${a.reaction ? ` — ${a.reaction}` : ""}`)
  );
  const talks = rec.talks.map((t) => item("💬", `${t.date} ${t.content || "（未填內容）"}`));

  trendPersonRecords.innerHTML = `
    <div class="trend-records-head">
      <span class="field-label">${escapeHtml(periodText(period))}　共 ${rec.acts.length + rec.talks.length} 筆</span>
      <button type="button" class="btn-link-plain" data-close-records="1">收起</button>
    </div>
    ${[...acts, ...talks].join("") || `<p class="hint-text">這段期間沒有紀錄。</p>`}`;
  trendPersonRecords.classList.remove("hidden");
});

trendPersonRecords.addEventListener("click", (e) => {
  if (e.target.closest("[data-close-records]")) trendPersonRecords.classList.add("hidden");
});

// ---------- 匯出 CSV ----------
// 一個人一組列，每個指標一列，欄位是各個期間——所以一列橫著看就是那個人的趨勢：
// 哪一週是「涼」、哪一週轉「熱」一眼就看得出來。時間單位跟畫面上一致（週／月／年）。
function exportTrendCsv() {
  const entries = trendEntries();
  if (entries.length === 0) {
    alert("目前沒有可以匯出的對象。");
    return;
  }
  const { periods } = trendPeriods();
  const unitLabel = { week: "週", month: "月", year: "年" }[trendUnit.value] || "週";

  // 每一格都是「那一段期間內」的值，跟畫面上的圖表完全一致
  const metrics = [
    { title: "道氣分數", value: (en, p) => spiritIn(en, p).score },
    { title: "道氣", value: (en, p) => spiritIn(en, p).label },
    { title: "成全熱度", value: (en, p) => heatIn(en, p).label },
    { title: "參與度", value: (en, p) => participationIn(en, p).label },
    { title: "互動度", value: (en, p) => interactionIn(en, p).label },
    { title: "期間內互動天數", value: (en, p) => interactionIn(en, p).count },
    { title: "期間內活動紀錄", value: (en, p) => recordsIn(en, p).acts.length },
    { title: "期間內聯絡紀錄", value: (en, p) => recordsIn(en, p).talks.length },
  ];

  const header = ["姓名", "系級", "歸屬", "成全狀況", "標籤", "指標", ...periods.map((p) => p.label)];

  const rows = [
    // 第一列標出每一段期間實際的起訖，免得只看到「8/3」不知道涵蓋到哪
    ["", "", "", "", "", "期間", ...periods.map((p) => periodText(p))],
  ];
  entries.forEach((en) => {
    metrics.forEach((m) => {
      rows.push([
        en.name || "",
        en.department || "",
        en._scope === "personal" ? "個人名單" : "團隊名單",
        en.status || "",
        (en.tags || []).join("、"),
        m.title,
        ...periods.map((p) => m.value(en, p)),
      ]);
    });
  });

  downloadCsv([header, ...rows], `${["名單趨勢", ...csvNameParts(), unitLabel, ymd(new Date())].join("_")}.csv`);
}

// 檔名裡標出這份是哪個單位、哪種歸屬、篩了哪些標籤，不然下載幾份就分不出來
function csvNameParts() {
  const scopePart =
    filterScope.value === "personal" ? "個人名單" : filterScope.value === "team" ? "團隊名單" : "";
  const tagPart = selectedTags.size > 0 ? [...selectedTags].join("+") : "";
  return [myUnitName, scopePart, tagPart].filter(Boolean);
}

// 把二維陣列變成 CSV 下載下來。開頭加 BOM，Excel 打開才不會變亂碼。
function downloadCsv(rows, filename) {
  const csv = rows
    .map((row) => row.map((cell) => `"${String(cell ?? "").replace(/"/g, '""')}"`).join(","))
    .join("\r\n");
  const blob = new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

// 匯出名單：只有姓名、系級、成全狀況、參與度、互動度五欄。
// 這份是要拿出去看的，背景、策略、做法、聯絡方式那些留在系統裡就好。
// 匯出的是**目前畫面上看得到的那幾位**（含搜尋、標籤、聯絡人等篩選），順序也照畫面上的排序。
function exportRosterCsv() {
  const entries = visibleEntries();
  if (entries.length === 0) {
    alert("目前沒有可以匯出的名單。");
    return;
  }
  const header = [
    "姓名",
    "系級",
    "成全狀況",
    `參與度（近${PARTICIPATION_DAYS}天參加場次）`,
    "參與活動總次數",
    "互動度",
  ];
  const rows = entries.map((en) => [
    en.name || "",
    en.department || "",
    en.status || "",
    participation(en).count, // 這一欄要的是次數本身，不是高／中／低
    totalAttended(en),
    interaction(en).label,
  ]);
  downloadCsv([header, ...rows], `${["名單", ...csvNameParts(), ymd(new Date())].join("_")}.csv`);
}

rosterExportBtn.addEventListener("click", exportRosterCsv);

// 趨勢分析夾在工具列與名單卡之間；名單卡一直都在，圖表只是把它篩成某一群
function showPage(mode) {
  pageMode = mode;
  const trend = mode === "trend";
  const strategy = mode === "strategy";
  trendView.classList.toggle("hidden", !trend);
  trendBtn.textContent = trend ? "收起趨勢分析" : "趨勢分析";
  trendBtn.classList.toggle("is-on", trend);
  // 成全策略自己就有名單（左邊那欄），所以名單卡與標籤篩選先收起來
  strategyView.classList.toggle("hidden", !strategy);
  strategyBtn.textContent = strategy ? "收起成全策略" : "成全策略";
  strategyBtn.classList.toggle("is-on", strategy);
  entriesList.classList.toggle("hidden", strategy);
  tagBar.classList.toggle("hidden", strategy);
  if (trend) {
    renderTrendCharts();
  } else {
    trendPersonPanel.classList.add("hidden");
    clearTrendFilter();
  }
  if (strategy) watchStrategies();
  else unwatchStrategies();
}

trendBtn.addEventListener("click", () => showPage(pageMode === "trend" ? "roster" : "trend"));
strategyBtn.addEventListener("click", () =>
  showPage(pageMode === "strategy" ? "roster" : "strategy")
);
trendUnit.addEventListener("change", () => {
  clearTrendFilter();
  renderTrendCharts();
});
trendFilterClear.addEventListener("click", clearTrendFilter);
trendExportBtn.addEventListener("click", exportTrendCsv);

trendCharts.addEventListener("click", (e) => {
  const target = e.target.closest(".trend-bar, .trend-legend-item");
  if (!target) return;
  selectTrendBucket(
    target.dataset.metric,
    Number(target.dataset.level),
    Number(target.dataset.index)
  );
});
trendCharts.addEventListener("keydown", (e) => {
  if (e.key !== "Enter" && e.key !== " ") return;
  const target = e.target.closest(".trend-bar");
  if (!target) return;
  e.preventDefault();
  selectTrendBucket(
    target.dataset.metric,
    Number(target.dataset.level),
    Number(target.dataset.index)
  );
});

trendPersonClose.addEventListener("click", () => {
  trendPersonPanel.classList.add("hidden");
  personTrendEntryId = null;
});
trendPersonUnit.addEventListener("change", renderPersonTrend);

// 轉向或改變視窗寬度時，圖表的尺寸策略（手機／桌機）要重算
let personResizeTimer = null;
window.addEventListener("resize", () => {
  if (!personTrendEntryId || trendPersonPanel.classList.contains("hidden")) return;
  clearTimeout(personResizeTimer);
  personResizeTimer = setTimeout(renderPersonTrend, 150);
});

// ---------- Modal open/close ----------
function openModal(entry = null) {
  entryForm.reset();
  if (entry) {
    modalTitle.textContent = "編輯名單";
    fieldId.value = entry.id;
    // 既有資料的歸屬只能透過「轉為團隊名單」變更，這裡鎖起來避免誤改
    fieldScope.value = entry._scope || "team";
    fieldScope.disabled = true;
    scopeHint.textContent =
      entry._scope === "personal"
        ? "這是你的個人名單，其他人看不到。要分享請用卡片上的「轉為團隊名單」。"
        : `這筆已在${teamName}名單，所有幹部都看得到。`;
    fieldName.value = entry.name || "";
    fieldGender.value = entry.gender || "";
    fieldDepartment.value = entry.department || "";
    fieldContactMethod.value = entry.contactMethod || "";
    fieldTags.setTags(entry.tags || []);
    fieldBackground.value = getBackground(entry);
    fieldContact.readOnly = false;
    fieldContact.value = entry.contact || "";
    fieldContacts.setTags(entry.contacts || []);
    teamContactDraft = fieldContact.value;
    fieldStatus.value = entry.status || "";
    fieldStrategy.value = entry.strategy || "";
    fieldMethod.value = entry.method || "";
    editingRoleRank = Number(entry.roleRank) || 0;
    fieldRole.value = String(editingRoleRank);
  } else {
    modalTitle.textContent = "新增名單";
    fieldId.value = "";
    fieldScope.disabled = false;
    fieldScope.value = "team";
    scopeHint.textContent = "個人名單只有你自己看得到，之後可以再轉為團隊名單。";
    fieldContact.readOnly = false;
    teamContactDraft = "";
    fieldTags.clear(); // form.reset() 清不到自訂的標籤欄
    fieldContacts.clear();
    editingRoleRank = 0;
    fieldRole.value = "0";
  }
  applyScopeToContactField();
  // 新增中的資料還不存在，沒有東西可刪
  deleteEntryBtn.classList.toggle("hidden", !entry);
  entryModal.classList.remove("hidden");
  fieldName.focus();
}

// 個人名單的聯絡人一定是自己：欄位照樣顯示，但填好自己的名字並鎖成唯讀
let teamContactDraft = "";
// 編輯中那一筆原本的身分：非講師沒有那個欄位，儲存時要原封不動寫回去
let editingRoleRank = 0;

function applyScopeToContactField() {
  const personal = fieldScope.value === "personal";
  if (personal) {
    if (!fieldContact.readOnly) teamContactDraft = fieldContact.value;
    fieldContact.value = myDisplayName();
  } else if (fieldContact.readOnly) {
    fieldContact.value = teamContactDraft;
  }
  fieldContact.readOnly = personal;
  fieldContact.classList.toggle("readonly-input", personal);
  fieldContact.placeholder = personal ? "" : "負責這位的人";
}

fieldScope.addEventListener("change", applyScopeToContactField);

function closeModal() {
  entryModal.classList.add("hidden");
  // 中途關掉就當這次轉換沒發生，免得下一次新增名單被誤綁到那場活動
  convertingGuest = null;
}

addEntryBtn.addEventListener("click", () => openModal());
cancelBtn.addEventListener("click", closeModal);
// 右上角的 × 等同取消
document.getElementById("cancel-x").addEventListener("click", closeModal);

// 編輯視窗裡的刪除：跟卡片上的刪除走同一套兩道確認，刪掉才關視窗
deleteEntryBtn.addEventListener("click", async () => {
  const entry = allEntries.find((en) => en.id === fieldId.value);
  if (!entry) return;
  deleteEntryBtn.disabled = true;
  try {
    if (await deleteEntryWithConfirm(entry)) closeModal();
  } finally {
    deleteEntryBtn.disabled = false;
  }
});
entryModal.addEventListener("click", (e) => {
  if (e.target === entryModal) closeModal();
});

// ---------- Create / Update / Delete ----------
entryForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  fieldTags.commitPending(); // 打了字卻沒按 Enter 的標籤也算數
  fieldContacts.commitPending();
  // 注意：activities / talks 不在這裡處理，改由各自的對話框獨立新增/編輯，
  // 這裡不能帶入這些欄位，否則 updateDoc 會把既有紀錄整個蓋掉。
  const data = {
    name: fieldName.value.trim(),
    gender: fieldGender.value,
    department: fieldDepartment.value.trim(),
    contactMethod: fieldContactMethod.value.trim(),
    tags: fieldTags.getTags(),
    background: fieldBackground.value.trim(),
    // 個人名單的聯絡人固定是自己
    contact: fieldScope.value === "personal" ? myDisplayName() : fieldContact.value.trim(),
    // 其他聯絡人：不含主要那一位，免得同一個名字出現兩次
    contacts: fieldContacts
      .getTags()
      .filter((c) => c !== (fieldScope.value === "personal" ? myDisplayName() : fieldContact.value.trim())),
    status: fieldStatus.value,
    strategy: fieldStrategy.value.trim(),
    method: fieldMethod.value.trim(),
    // 身分決定誰看得到這一筆；只有講師的表單上有這個欄位，其他人一律存 0（非組員）
    roleRank:
      myRank >= ENTRY_ROLE_RANK ? Number(fieldRole.value) || 0 : Number(editingRoleRank) || 0,
    updatedAt: serverTimestamp(),
    updatedBy: auth.currentUser?.email || null,
  };

  const id = fieldId.value;
  try {
    if (id) {
      // 編輯時不動歸屬（要換歸屬請用卡片上的「轉為團隊名單」）
      await updateDoc(entryRef(id), data);
      const edited = allEntries.find((en) => en.id === id);
      if (edited?._scope !== "personal") await writeRosterIndex(id, data);
      logUpdate("entry", `更新了「${data.name}」的名單資料`, { id, roleRank: data.roleRank });
    } else {
      const personal = fieldScope.value === "personal";
      const ref = await addDoc(unitCol(personal ? PERSONAL_COLLECTION : ENTRIES_COLLECTION), {
        ...data,
        ...(personal ? { ownerUid: auth.currentUser?.uid || null } : {}),
        activities: [],
        talks: [],
        createdAt: serverTimestamp(),
        createdBy: auth.currentUser?.email || null,
      });
      if (!personal) await writeRosterIndex(ref.id, data);
      logUpdate("entry", `新增了名單「${data.name}」${personal ? "（個人名單）" : ""}`, {
        id: ref.id,
        roleRank: data.roleRank,
      });
      // 這一筆是從活動裡的「還不在名單上」轉過來的，活動那邊要改指到它
      if (convertingGuest) await finishGuestConversion(ref.id);
    }
    closeModal();
  } catch (err) {
    alert("儲存失敗：" + err.message);
  }
});

// ---------- 匯入名單（.xlsx 批次） ----------
// 跟班務的「匯入課程」同一套做法：讀第一張工作表，某一列當欄位名稱，
// 先給預覽（哪幾筆是新的、哪幾筆已經在名單上）再寫入。
const rosterImportBtn = document.getElementById("roster-import-btn");
const rosterImportInput = document.getElementById("roster-import-input");
const rosterImportModal = document.getElementById("roster-import-modal");
const rosterImportSummary = document.getElementById("roster-import-summary");
const rosterImportScope = document.getElementById("roster-import-scope");
const rosterImportList = document.getElementById("roster-import-list");
const rosterImportStatus = document.getElementById("roster-import-status");
const rosterImportConfirm = document.getElementById("roster-import-confirm");

// 欄位名稱用完全比對（正規化之後），不然「其他聯絡人」會先被「聯絡人」吃掉
const IMPORT_COLUMNS = [
  ["name", ["姓名", "名字", "名稱", "name"]],
  ["gender", ["性別", "乾坤", "gender"]],
  ["department", ["系級", "科系", "系所", "班級", "年級", "department"]],
  ["contactMethod", ["聯絡方式", "連絡方式", "聯繫方式", "聯絡資訊", "連絡資訊"]],
  ["tags", ["標籤", "tag", "tags"]],
  ["background", ["背景", "背景資料", "簡介", "background"]],
  ["contact", ["主要聯絡人", "聯絡人", "連絡人", "負責人", "成全者"]],
  ["contacts", ["其他聯絡人", "其他連絡人", "協助聯絡人", "其他成全者"]],
  ["status", ["成全狀況", "狀況", "進度", "status"]],
  ["strategy", ["策略", "strategy"]],
  ["method", ["做法", "作法", "method"]],
];
// IG／Line／電話各自一欄的表也讀得進來：每一欄併成聯絡方式裡的一行「IG：xxx」
const CONTACT_COLUMNS = [
  "ig",
  "instagram",
  "line",
  "lineid",
  "電話",
  "手機",
  "fb",
  "facebook",
  "臉書",
  "微信",
  "wechat",
  "email",
  "e-mail",
  "信箱",
];

function normalizeHeader(text) {
  return String(text || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "")
    .replace(/[()（）:：*]/g, "");
}

// 這一列是不是欄位名稱列：認得出「姓名」才算，順便把每一欄對到哪個欄位記下來
function mapImportColumns(row) {
  const fields = {};
  const contactCols = [];
  (row || []).forEach((cell, i) => {
    const head = normalizeHeader(cell);
    if (!head) return;
    const hit = IMPORT_COLUMNS.find(([, aliases]) => aliases.includes(head));
    if (hit && fields[hit[0]] == null) {
      fields[hit[0]] = i;
    } else if (CONTACT_COLUMNS.includes(head)) {
      contactCols.push({ col: i, label: String(cell).trim() });
    }
  });
  return fields.name == null ? null : { fields, contactCols };
}

// 表單上的選項就是唯一的一份清單，這裡直接讀它，免得兩邊各寫一份會走鐘
function knownStatuses() {
  return [...fieldStatus.options].map((o) => o.value).filter(Boolean);
}

function splitList(text) {
  return String(text || "")
    .split(/[、,，;；/／\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseRosterSheet(rows) {
  let header = null;
  let headerRow = -1;
  for (let i = 0; i < Math.min(rows.length, 10); i += 1) {
    const m = mapImportColumns(rows[i]);
    if (m) {
      header = m;
      headerRow = i;
      break;
    }
  }
  if (!header) return null;

  const { fields, contactCols } = header;
  const cell = (row, key) => (fields[key] == null ? "" : String((row || [])[fields[key]] || "").trim());
  const statuses = knownStatuses();

  return rows.slice(headerRow + 1).flatMap((row) => {
    const name = cell(row, "name");
    if (!name) return []; // 沒名字就不是一筆名單（空列、備註列、合計列）
    const gender = cell(row, "gender");
    const status = cell(row, "status");
    // 分散在好幾欄的聯絡方式併成一行一種，本來就有「聯絡方式」欄的話排在最前面
    const contactLines = [
      cell(row, "contactMethod"),
      ...contactCols
        .map(({ col, label }) => {
          const value = String((row || [])[col] || "").trim();
          return value ? `${label}：${value}` : "";
        })
        .filter(Boolean),
    ].filter(Boolean);
    return [
      {
        name,
        // 有人習慣寫男／女，一律轉成乾／坤；認不得的就留空
        gender: gender === "乾" || gender === "男" ? "乾" : gender === "坤" || gender === "女" ? "坤" : "",
        department: cell(row, "department"),
        contactMethod: contactLines.join("\n"),
        tags: splitList(cell(row, "tags")),
        background: cell(row, "background"),
        contact: cell(row, "contact"),
        contacts: splitList(cell(row, "contacts")),
        // 成全狀況要對得上表單裡的選項，不然編輯視窗會顯示空白
        status: statuses.includes(status) ? status : "",
        strategy: cell(row, "strategy"),
        method: cell(row, "method"),
      },
    ];
  });
}

let importRows = [];

// 同名同系級就當作已經在名單上；檔案裡自己重複的也只留第一筆
function renderRosterImportPreview() {
  const key = (r) => `${(r.name || "").trim()}|${(r.department || "").trim()}`;
  const existing = new Set(allEntries.map(key));
  const seen = new Set();
  const marked = importRows.map((r) => {
    const k = key(r);
    const dup = existing.has(k) || seen.has(k);
    seen.add(k);
    return { row: r, dup };
  });
  const fresh = marked.filter((m) => !m.dup).map((m) => m.row);

  rosterImportSummary.textContent = `（${importRows.length} 筆，其中 ${fresh.length} 筆是新的）`;
  rosterImportList.innerHTML = marked.length
    ? marked
        .map(
          ({ row, dup }) => `
        <div class="roster-import-row ${dup ? "is-dup" : ""}">
          <span class="roster-import-name">${escapeHtml(row.name)}</span>
          ${[row.gender, row.department, row.status, row.contactMethod.split("\n")[0], row.contact ? `聯絡人：${row.contact}` : ""]
            .filter(Boolean)
            .map((t) => `<span class="roster-import-meta">${escapeHtml(t)}</span>`)
            .join("")}
          ${dup ? `<span class="roster-import-dup">已有</span>` : ""}
        </div>`
        )
        .join("")
    : `<p class="hint-text">這個檔案裡沒有讀到任何一筆名單。</p>`;
  rosterImportConfirm.disabled = fresh.length === 0;
  rosterImportConfirm.textContent = fresh.length ? `確定匯入 ${fresh.length} 筆` : "沒有新的名單可匯入";
  return fresh;
}

function closeRosterImport() {
  importRows = [];
  rosterImportModal.classList.add("hidden");
  rosterImportStatus.textContent = "";
}

async function handleRosterFile(file) {
  try {
    const { readSheet } = await import("./xlsx.js");
    const parsed = parseRosterSheet(await readSheet(file));
    if (!parsed) {
      alert("這個檔案裡找不到「姓名」那一欄，請確認第一列是欄位名稱。");
      return;
    }
    importRows = parsed;
    rosterImportScope.value = "team";
    rosterImportModal.classList.remove("hidden");
    rosterImportStatus.textContent = "";
    renderRosterImportPreview();
  } catch (err) {
    alert("讀取失敗：" + err.message);
  }
}

async function confirmRosterImport() {
  const fresh = renderRosterImportPreview();
  if (fresh.length === 0) return;
  const personal = rosterImportScope.value === "personal";
  rosterImportConfirm.disabled = true;
  rosterImportStatus.textContent = `匯入中（0/${fresh.length}）...`;
  let done = 0;
  try {
    for (const row of fresh) {
      const data = {
        ...row,
        // 個人名單的聯絡人固定是自己
        contact: personal ? myDisplayName() : row.contact,
        contacts: row.contacts.filter((c) => c !== (personal ? myDisplayName() : row.contact)),
        // 匯入一律是非組員；要設身分請匯入後個別編輯（規則也只讓講師設身分）
        roleRank: 0,
        updatedAt: serverTimestamp(),
        updatedBy: auth.currentUser?.email || null,
      };
      const ref = await addDoc(unitCol(personal ? PERSONAL_COLLECTION : ENTRIES_COLLECTION), {
        ...data,
        ...(personal ? { ownerUid: auth.currentUser?.uid || null } : {}),
        activities: [],
        talks: [],
        createdAt: serverTimestamp(),
        createdBy: auth.currentUser?.email || null,
      });
      if (!personal) await writeRosterIndex(ref.id, data);
      done += 1;
      rosterImportStatus.textContent = `匯入中（${done}/${fresh.length}）...`;
    }
    // 一次匯入很多筆，動態記一筆總數就好，不必每一位都記
    logUpdate("entry", `匯入了 ${done} 筆名單${personal ? "（個人名單）" : ""}`);
    closeRosterImport();
    alert(`已匯入 ${done} 筆名單。`);
  } catch (err) {
    rosterImportConfirm.disabled = false;
    rosterImportStatus.textContent = `匯入了 ${done} 筆之後失敗：${err.message}`;
  }
}

rosterImportBtn.addEventListener("click", () => rosterImportInput.click());
rosterImportInput.addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  e.target.value = ""; // 同一個檔案再選一次也要有反應
  if (file) await handleRosterFile(file);
});
rosterImportScope.addEventListener("change", renderRosterImportPreview);
rosterImportConfirm.addEventListener("click", confirmRosterImport);
document.getElementById("roster-import-cancel").addEventListener("click", closeRosterImport);
document.getElementById("roster-import-x").addEventListener("click", closeRosterImport);
rosterImportModal.addEventListener("click", (e) => {
  if (e.target === rosterImportModal) closeRosterImport();
});

entriesList.addEventListener("click", async (e) => {
  // 點長文字儲存格：展開/收合
  const clampEl = e.target.closest(".cell-clamp");
  if (clampEl) {
    clampEl.classList.toggle("expanded");
    return;
  }

  const btn = e.target.closest("button[data-action]");
  if (!btn) return;
  const id = btn.dataset.id;
  const entry = allEntries.find((en) => en.id === id);

  if (btn.dataset.action === "edit") {
    openModal(entry);
  } else if (btn.dataset.action === "activities") {
    openActivityModal(entry);
  } else if (btn.dataset.action === "talks") {
    openTalkModal(entry);
  } else if (btn.dataset.action === "ai") {
    openAiModal(entry);
  } else if (btn.dataset.action === "heat") {
    openHeatModal(entry);
  } else if (btn.dataset.action === "trend") {
    // 單人趨勢畫在趨勢區塊裡；趨勢區塊沒開就順手打開
    if (pageMode !== "trend") showPage("trend");
    showPersonTrend(entry.id);
  } else if (btn.dataset.action === "to-team") {
    if (
      confirm(
        `確定把「${entry.name}」轉為${teamName}名單嗎？轉移後所有幹部都看得到這筆資料（含紀錄與備註），且無法從網頁上轉回個人名單。`
      )
    ) {
      await transferToTeam(entry);
    }
  } else if (btn.dataset.action === "delete") {
    await deleteEntryWithConfirm(entry);
  }
});

// 刪除名單是不可復原的，所以問兩次：先講清楚會連什麼一起沒了，
// 再要求把姓名打一次——避免按錯位置就整筆消失。
async function deleteEntryWithConfirm(entry) {
  const acts = (entry.activities || []).length;
  const talks = (entry.talks || []).length;
  const records =
    acts + talks > 0
      ? `\n會連同 ${acts} 筆活動紀錄與 ${talks} 筆聯絡紀錄一起刪掉。`
      : "";

  if (
    !confirm(
      `確定要刪除「${entry.name}」的資料嗎？${records}\n\n此動作無法復原，也沒有備份可以還原。`
    )
  ) {
    return false;
  }

  const typed = prompt(`再確認一次：請輸入「${entry.name}」以完成刪除。`, "");
  if (typed === null) return false;
  if (typed.trim() !== (entry.name || "").trim()) {
    alert("輸入的姓名不符，已取消刪除。");
    return false;
  }

  try {
    await deleteDoc(entryRef(entry));
    if (entry._scope !== "personal") await removeRosterIndex(entry.id);
    return true;
  } catch (err) {
    alert("刪除失敗：" + err.message);
    return false;
  }
}

// ---------- 活動管理（月曆檢視） ----------
const EVENT_TYPES = ["廣結善緣", "獻供", "求道", "成全", "法會", "班程", "幹訓", "會議"];

// 單日活動只出現一個日期選擇；勾了「多日活動」才顯示結束日期
function applyMultidayToggle() {
  const multi = eventMultiday.checked;
  newEventEndDate.classList.toggle("hidden", !multi);
  if (!multi) newEventEndDate.value = "";
  else if (!newEventEndDate.value) newEventEndDate.value = newEventDate.value;
}

eventMultiday.addEventListener("change", applyMultidayToggle);
const WEEKDAYS = ["日", "一", "二", "三", "四", "五", "六"];
const INVITE_STATUSES = [
  "預定邀約",
  "已邀約待回覆",
  "回覆不確定",
  "已回覆可以",
  "已回覆不行",
];
// 「會來」的那一階：要回報的人、當天到場的人都算在這裡
const INVITE_YES = "已回覆可以";

let calCursor = firstOfMonth(new Date()); // 目前顯示的月份（該月 1 號）
let editingEventId = null;
let editingEventInvites = []; // [{ entryId, status }]

function firstOfMonth(d) {
  return new Date(d.getFullYear(), d.getMonth(), 1);
}

// 本機日期 → YYYY-MM-DD（避免 toISOString 的時區位移）
function ymd(d) {
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

// 該日期字串當天有哪些活動（涵蓋多日活動的每一天）
function eventsOnDay(dayStr) {
  return allEvents.filter((ev) => {
    const start = ev.date || "";
    const end = ev.endDate || ev.date || "";
    return start && dayStr >= start && dayStr <= end;
  });
}

function renderCalendar() {
  const year = calCursor.getFullYear();
  const month = calCursor.getMonth();
  calTitle.textContent = `${year} 年 ${month + 1} 月`;

  const firstWeekday = new Date(year, month, 1).getDay(); // 0=日
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const todayStr = ymd(new Date());

  // 補滿完整週：第一格從當月 1 號往前推到週日，總格數湊成 7 的倍數
  const totalCells = Math.ceil((firstWeekday + daysInMonth) / 7) * 7;
  const gridStart = new Date(year, month, 1 - firstWeekday);

  let html = WEEKDAYS.map((w) => `<div class="cal-weekday">${w}</div>`).join("");

  for (let i = 0; i < totalCells; i++) {
    const cellDate = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i);
    const dayStr = ymd(cellDate);
    const inMonth = cellDate.getMonth() === month;
    const chips = eventsOnDay(dayStr)
      .map(
        (ev) =>
          `<div class="cal-event type-${escapeHtml(ev.type)}" data-id="${ev.id}" title="${escapeHtml(ev.name)}（${escapeHtml(ev.type)}）">${escapeHtml(ev.name)}</div>`
      )
      .join("");
    const cls =
      "cal-cell" +
      (inMonth ? "" : " cal-other-month") +
      (dayStr === todayStr ? " cal-today" : "");
    html += `
      <div class="${cls}" data-day="${dayStr}">
        <div class="cal-daynum">${cellDate.getDate()}</div>
        ${chips}
      </div>`;
  }

  calendarEl.innerHTML = html;
}

// 活動編輯裡的回報按鈕。回報完（或按過「回報完成」）的活動就不再出現在
// 提醒列表裡，等於沒有入口可以回去改——所以這顆按鈕要一直在。
function applyEventReportBtn(ev) {
  const { total, done } = reportProgress(ev);
  const started = done > 0 || ev.attendanceReported;
  eventReportBtn.textContent = started ? "重新回報" : "回報參與狀況";
  eventReportBtn.title = started
    ? `已經回報過 ${done} 位，點進去可以改——之前填的內容都會帶出來`
    : "回報誰有來、當天的反應";
  // 沒有人回覆可以、也還沒回報過任何人：沒有東西好回報
  eventReportBtn.classList.toggle("hidden", total === 0 && !started);
}

// 進入編輯模式：把某活動載入表單（含邀約名單）
function startEditEvent(ev) {
  editingEventId = ev.id;
  editingEventInvites = (ev.invites || []).map((i) => ({ ...i }));
  newEventDate.value = ev.date || "";
  newEventEndDate.value = ev.endDate || "";
  eventMultiday.checked = !!ev.endDate && ev.endDate !== ev.date;
  applyMultidayToggle();
  newEventName.value = ev.name || "";
  newEventType.value = ev.type || EVENT_TYPES[0];
  eventFormMode.textContent = "編輯活動";
  addEventBtn.classList.add("hidden");
  saveEventBtn.classList.remove("hidden");
  deleteEventBtn.classList.remove("hidden");
  cancelEditBtn.classList.remove("hidden");
  inviteSection.classList.remove("hidden"); // 邀約名單只在編輯既有活動時有意義
  newInvitePerson.value = "";
  inviteAiStatus.textContent = "";
  closeInviteNoteEditor();
  renderInviteList();
  responseSection.classList.remove("hidden"); // 回應一覽同樣只在編輯既有活動時有意義
  applyEventReportBtn(ev);
  photoSection.classList.remove("hidden"); // 照片也只在編輯既有活動時有意義
  photoStatus.textContent = "";
  loadEventPhotos(ev.id);
  newEventName.focus();
}

// 回到新增模式
function resetEventForm() {
  editingEventId = null;
  editingEventInvites = [];
  newEventDate.value = "";
  newEventEndDate.value = "";
  eventMultiday.checked = false;
  applyMultidayToggle();
  newEventName.value = "";
  newEventType.value = EVENT_TYPES[0];
  eventFormMode.textContent = "新增活動";
  addEventBtn.classList.remove("hidden");
  saveEventBtn.classList.add("hidden");
  deleteEventBtn.classList.add("hidden");
  cancelEditBtn.classList.add("hidden");
  inviteSection.classList.add("hidden");
  responseSection.classList.add("hidden");
  photoSection.classList.add("hidden");
  photoStatus.textContent = "";
  eventPhotos = [];
  newInvitePerson.value = "";
  inviteAiStatus.textContent = "";
  closeInviteNoteEditor();
}

// ---------- 活動邀約名單 ----------
// 邀約只需要名字，所以身分階梯擋不到的人也照樣顯示得出來（名字取自姓名索引）
// ===== 還不在名單上的人（來賓） =====
// 邀約時打了一個名單上沒有的名字，可以先用這個名字加進活動，
// 之後在「活動回報」那裡再把他轉成正式名單（entryId 跟著換成真正那一筆）。
// 做法是給他一個 guest: 開頭的假 id，這樣邀約看板、備註、回報那些
// 本來就用 entryId 當鑰匙的地方全部照舊運作。
const GUEST_PREFIX = "guest:";

function isGuestId(entryId) {
  return typeof entryId === "string" && entryId.startsWith(GUEST_PREFIX);
}

function newGuestId() {
  return `${GUEST_PREFIX}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

// 來賓的名字跟著邀約那一筆走，所以要從活動裡找
function guestName(entryId) {
  if (!isGuestId(entryId)) return "";
  const fromOpen = editingEventInvites.find((i) => i.entryId === entryId)?.guestName;
  if (fromOpen) return fromOpen;
  for (const ev of allEvents) {
    const hit = (ev.invites || []).find((i) => i.entryId === entryId);
    if (hit?.guestName) return hit.guestName;
  }
  return "";
}

function entryName(entryId) {
  return (
    allEntries.find((en) => en.id === entryId)?.name ||
    rosterNames.find((r) => r.id === entryId)?.name ||
    guestName(entryId) ||
    ""
  );
}

// 其他人（或自己另一分頁）改了同一個活動時，同步刷新開著的邀約名單
function refreshOpenInviteList() {
  if (!editingEventId) return;
  const ev = allEvents.find((x) => x.id === editingEventId);
  if (!ev) return;
  editingEventInvites = (ev.invites || []).map((i) => ({ ...i }));
  renderInviteList();
}

function renderInviteList() {
  // 摘要：各狀態各幾人
  const counts = INVITE_STATUSES.map(
    (s) => `${s} ${editingEventInvites.filter((i) => i.status === s).length}`
  ).join("／");
  inviteSummary.textContent = editingEventInvites.length ? `（${counts}）` : "";

  // 一個狀態一框。電腦上可以把人拖到別框；點名字會打開下方的備註區，
  // 狀態下拉在那裡——iOS 的瀏覽器沒有 HTML5 拖放，那才是手機上改狀態的路。
  inviteBoard.innerHTML = INVITE_STATUSES.map((status) => {
    const members = editingEventInvites.filter((i) => i.status === status);
    const chips = members
      .map((inv) => {
        const name = entryName(inv.entryId);
        const note = (inv.note || "").trim();
        const guest = isGuestId(inv.entryId);
        return `
          <div class="invite-chip" draggable="true" data-entry-id="${inv.entryId}">
            <div class="invite-chip-top">
              <span class="invite-chip-name ${name ? "" : "invite-missing"}" title="${escapeHtml(name || "")}（點一下編輯備註）">${escapeHtml(name || "（對象已刪除）")}</span>
              <button type="button" class="invite-remove" title="移除">×</button>
            </div>
            ${
              guest || inv.walkIn
                ? `<div class="invite-chip-flags">
                     ${guest ? `<span class="invite-guest" title="還不在名單上，可以在「活動回報」裡轉成正式名單">未入名單</span>` : ""}
                     ${inv.walkIn ? `<span class="invite-walkin" title="當天才來的，不是事先回覆可以">當天到場</span>` : ""}
                   </div>`
                : ""
            }
            ${note ? `<div class="invite-chip-note" title="${escapeHtml(note)}">${escapeHtml(note)}</div>` : ""}
          </div>`;
      })
      .join("");
    return `
      <div class="invite-col" data-status="${status}">
        <div class="invite-col-head">${status}<span class="invite-col-count">${members.length}</span></div>
        <div class="invite-col-body">${
          chips || '<div class="invite-col-empty">拖曳卡片至此</div>'
        }</div>
      </div>`;
  }).join("");

  // 清單只在使用者正在輸入時才需要更新；沒點進輸入框就不要自己跳出來
  if (document.activeElement === newInvitePerson) renderInviteSuggestions();
  renderResponseTable();
}

// 自己做的搜尋清單（不用 <datalist>：中文 IME 輸入時它常常不篩選，等於不能搜尋）
// 清單不要那麼容易跳出來：點進輸入框還不算，真的打了字才列。
// 之前一聚焦就把整份名單攤開，等於每次要加人都先被一張清單擋住視線。
const INVITE_SUGGEST_MIN = 1;

// 剛剛從下拉清單點選的那一位。再打字就作廢（打的字已經不是他了）。
let pickedInviteEntryId = null;

function renderInviteSuggestions() {
  // 只有點進輸入框時才顯示，避免一開啟活動就掛著一張下拉清單；
  // 但清單已經開著就留著——手機上手指按下去輸入框會先失焦，
  // 清單若跟著收起來，那一下就落在已經消失的元素上（點不到）
  const open = !inviteSuggestions.classList.contains("hidden");
  if (document.activeElement !== newInvitePerson && !open) {
    hideInviteSuggestions();
    return;
  }

  const q = newInvitePerson.value.trim().toLowerCase();
  // 還沒打到字就什麼都不顯示（也不顯示「找不到」）
  if (q.length < INVITE_SUGGEST_MIN) {
    inviteSuggestions.innerHTML = "";
    hideInviteSuggestions();
    return;
  }

  // 已經在邀約名單裡的人也列出來（標出目前狀況）：點名字不會直接加進去，
  // 所以列著不會誤加，而且「他回覆不行卻還是來了」正是要從這裡挑他再按「當天來的人」。
  const invited = new Map(editingEventInvites.map((i) => [i.entryId, i.status]));
  const matches = invitableEntries()
    .filter((en) =>
      // 索引來的只有姓名與系級可以搜；看得到的名單連背景一起搜
      [en.name, en.department, en._fromIndex ? "" : getBackground(en)]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(q)
    )
    .slice(0, 8);

  if (matches.length === 0) {
    inviteSuggestions.innerHTML = `<div class="invite-suggestion-empty">找不到「${escapeHtml(
      newInvitePerson.value.trim()
    )}」</div>`;
    inviteSuggestions.classList.remove("hidden");
    return;
  }

  inviteSuggestions.innerHTML = matches
    .map((en) => {
      const status = invited.get(en.id);
      return `<div class="invite-suggestion" data-id="${en.id}" data-name="${escapeHtml(en.name || "")}">${escapeHtml(en.name)}${
        en.department ? `<span class="suggestion-meta">${escapeHtml(en.department)}</span>` : ""
      }${status ? `<span class="suggestion-status">${escapeHtml(status)}</span>` : ""}</div>`;
    })
    .join("");
  inviteSuggestions.classList.remove("hidden");
}

function hideInviteSuggestions() {
  inviteSuggestions.classList.add("hidden");
}

async function addInviteByEntryId(entryId) {
  if (!entryId || editingEventInvites.some((i) => i.entryId === entryId)) return;
  const status = newInviteStatus.value;
  editingEventInvites.push({ entryId, status });
  newInvitePerson.value = "";
  inviteAiStatus.textContent = "";
  renderInviteList();
  hideInviteSuggestions();
  await persistInvites();
  // 加進來時就已經是「已邀約待回覆」之類的話，那也是一次聯絡
  await logInviteTalk(entryId, status);
}

// 當天才來的人：沒邀約（或回了不行）卻出現在現場。
// 要回報得到他，就得在邀約名單裡——放進「已回覆可以」那一欄（他人確實來了），
// 另外標記 walkIn，看板與回應一覽才看得出他是當天才加的，不是事先答應的。
// 已經在名單上但狀態不是「可以」的，就直接把他搬過去。
async function addWalkIn(entryId, guestName = "") {
  if (!entryId) return;
  const existing = editingEventInvites.find((i) => i.entryId === entryId);
  if (existing) {
    existing.status = INVITE_YES;
    existing.walkIn = true;
  } else {
    editingEventInvites.push({
      entryId,
      status: INVITE_YES,
      walkIn: true,
      ...(guestName ? { guestName } : {}),
    });
  }
  newInvitePerson.value = "";
  inviteAiStatus.textContent = `已把「${entryName(entryId) || guestName}」記成當天到場，活動回報裡就有他了。`;
  renderInviteList();
  hideInviteSuggestions();
  await persistInvites();
}

// 把邀約名單整理成一段文字，貼到群組裡報告用。
// 一個狀態一行，備註放在名字後面的括號裡：
//   已回覆可以：王小明(第二天可以)、林小美、張大同
function inviteListText() {
  return INVITE_STATUSES.map((status) => {
    const members = editingEventInvites.filter((i) => i.status === status);
    if (!members.length) return "";
    const names = members
      .map((inv) => {
        const name = entryName(inv.entryId) || "（對象已刪除）";
        const note = (inv.note || "").trim();
        return note ? `${name}(${note})` : name;
      })
      .join("、");
    return `${status}：${names}`;
  })
    .filter(Boolean)
    .join("\n");
}

// navigator.clipboard 在不安全的來源（http）或舊瀏覽器上沒有，
// 那時用一個暫時的 textarea 加 execCommand 兜底。
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const box = document.createElement("textarea");
      box.value = text;
      box.setAttribute("readonly", "");
      box.style.position = "fixed";
      box.style.opacity = "0";
      document.body.appendChild(box);
      box.select();
      const ok = document.execCommand("copy");
      box.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

copyInviteBtn.addEventListener("click", async () => {
  const text = inviteListText();
  if (!text) {
    inviteAiStatus.textContent = "這場活動還沒有邀約名單。";
    return;
  }
  const ok = await copyText(text);
  inviteAiStatus.textContent = ok
    ? `已複製邀約名單（${editingEventInvites.length} 人）。`
    : "複製失敗，請手動選取。";
});

// 還不在名單上的人：名字跟著邀約那一筆存，不寫進任何名單集合
async function addGuestInvite(name) {
  const status = newInviteStatus.value;
  editingEventInvites.push({ entryId: newGuestId(), guestName: name, status });
  newInvitePerson.value = "";
  inviteAiStatus.textContent = `已把「${name}」加進這場活動（還不在名單上）。`;
  renderInviteList();
  hideInviteSuggestions();
  await persistInvites();
}

// 打字時晚一點再算：中文選字每按一鍵都會發 input，清單會一直跳動。
// 選字還沒送出（isComposing）就先不動，等落字或停手一下再列。
let inviteSuggestTimer = null;
function scheduleInviteSuggestions(delay = 180) {
  clearTimeout(inviteSuggestTimer);
  inviteSuggestTimer = setTimeout(renderInviteSuggestions, delay);
}

newInvitePerson.addEventListener("input", (e) => {
  pickedInviteEntryId = null; // 自己改過字就不算先前點選的那一位
  if (e.isComposing) return;
  scheduleInviteSuggestions();
});
newInvitePerson.addEventListener("compositionend", () => scheduleInviteSuggestions(0));
newInvitePerson.addEventListener("focus", renderInviteSuggestions);
// 不在 blur 收清單（手機上會在點到之前就消失），改成碰到這一區以外才收
document.addEventListener(
  "pointerdown",
  (e) => {
    if (!(e.target instanceof Element) || !e.target.closest(".invite-person-wrap")) {
      hideInviteSuggestions();
    }
  },
  true
);

// 點清單上的名字只是「選好是誰」，不會直接加進去——
// 現在有兩顆按鈕（加入／當天來的人），點一下就加等於幫人決定了是哪一種。
bindPick(inviteSuggestions, ".invite-suggestion", (item) => {
  pickedInviteEntryId = item.dataset.id;
  newInvitePerson.value = item.dataset.name || "";
  hideInviteSuggestions();
  newInvitePerson.focus();
  inviteAiStatus.textContent = `已選「${item.dataset.name || ""}」——再按「加入」或「＋ 當天來的人」。`;
});

async function persistInvites() {
  if (!editingEventId) return;
  try {
    await updateDoc(unitDoc(EVENTS_COLLECTION, editingEventId), {
      invites: editingEventInvites,
      updatedAt: serverTimestamp(),
      updatedBy: auth.currentUser?.email || null,
    });
  } catch (err) {
    alert("儲存邀約名單失敗：" + err.message);
  }
}

// 輸入框打的字是指名單上的誰。兩顆按鈕（加入、當天來的人）共用同一套判斷。
// 回傳 { entry } ＝找到了；{ guest: 名字 } ＝名單上沒有，要當來賓加；
// null ＝已經講過原因了（訊息留在提示列），不要繼續。
// walkIn 時連已經在邀約名單裡的人也算找到——他回了「不行」卻還是來了，
// 那正是要把他搬到「已回覆可以」的時候。
function resolveTypedPerson(typed, { walkIn = false } = {}) {
  const invited = new Set(editingEventInvites.map((i) => i.entryId));
  // 剛剛從清單上點過名字：就用那一位，不要再猜一次
  // （同名同姓時猜得到的只會是第一個）
  const picked = pickedInviteEntryId && allEntries.find((en) => en.id === pickedInviteEntryId);
  if (picked && (picked.name || "").trim() === typed) {
    if (!walkIn && invited.has(picked.id)) {
      inviteAiStatus.textContent = `「${typed}」已經在邀約名單裡了——當天真的來了的話按「＋ 當天來的人」。`;
      newInvitePerson.focus();
      return null;
    }
    return { entry: picked };
  }
  const pool = walkIn ? allEntries : allEntries.filter((en) => !invited.has(en.id));
  // 先找完全相同的姓名，其次接受部分輸入（只在唯一時才自動選，避免加錯人）
  const exact = pool.find((en) => (en.name || "").trim() === typed);
  const partial = pool.filter((en) => (en.name || "").includes(typed));
  const match = exact || (partial.length === 1 ? partial[0] : null);
  if (match) return { entry: match };

  if (!walkIn && allEntries.some((en) => (en.name || "").trim() === typed)) {
    inviteAiStatus.textContent = `「${typed}」已經在邀約名單裡了。`;
    newInvitePerson.focus();
    return null;
  }
  if (partial.length > 1) {
    inviteAiStatus.textContent = `符合「${typed}」的有多位，請從清單中點選。`;
    newInvitePerson.focus();
    return null;
  }
  // 名單上沒有這個人：講清楚，讓他自己決定要不要先把名字掛上去。
  // 活動現場常常臨時多一位，當下沒空建名單，但那個人該出現在邀約裡。
  if (
    !confirm(
      `「${typed}」還不在名單上。\n\n` +
        `要先用這個名字加進這場活動嗎？\n` +
        "之後在「活動回報」裡可以把他轉成正式名單（補系級、成全狀況那些）。"
    )
  ) {
    newInvitePerson.focus();
    return null;
  }
  return { guest: typed };
}

addInviteBtn.addEventListener("click", async () => {
  const typed = newInvitePerson.value.trim();
  if (!typed) {
    newInvitePerson.focus();
    return;
  }
  const hit = resolveTypedPerson(typed);
  if (!hit) return;
  if (hit.guest) await addGuestInvite(typed);
  else await addInviteByEntryId(hit.entry.id);
});

// 當天才出現的人：不管原本有沒有邀約，一鍵記成到場，回報時就看得到他
walkInBtn.addEventListener("click", async () => {
  const typed = newInvitePerson.value.trim();
  if (!typed) {
    newInvitePerson.focus();
    return;
  }
  const hit = resolveTypedPerson(typed, { walkIn: true });
  if (!hit) return;
  if (hit.guest) await addWalkIn(newGuestId(), typed);
  else await addWalkIn(hit.entry.id);
});

// Enter 直接加入，不用移到按鈕
newInvitePerson.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.isComposing) {
    e.preventDefault();
    addInviteBtn.click();
  }
});

inviteBoard.addEventListener("click", async (e) => {
  const chip = e.target.closest(".invite-chip");
  if (!chip) return;

  if (e.target.closest(".invite-remove")) {
    editingEventInvites = editingEventInvites.filter((i) => i.entryId !== chip.dataset.entryId);
    closeInviteNoteEditor();
    renderInviteList();
    await persistInvites();
    return;
  }

  // 點名字：在下方的編輯區改備註（不擠在名字旁邊）
  if (e.target.closest(".invite-chip-name")) openInviteNoteEditor(chip.dataset.entryId);
});

// 邀約狀況變成「已邀約待回覆／回覆不確定／已回覆可以／已回覆不行」＝真的跟人接觸過了，
// 順手記一筆聯絡紀錄，省得同一件事要再手動抄一次。
// 「預定邀約」只是自己先圈起來、還沒去問，所以不記。
const INVITE_NO_TALK = "預定邀約";

// 名稱後面帶上活動日期，這筆紀錄自己就說得清是哪一場——
// 同名活動不只一場時（共修、獻供…），只寫名稱的話每一場都會認領它。
function inviteTalkContent(ev, status, note) {
  const base = `${status}「${ev.name || "未命名活動"}」${eventDateTag(ev)}`;
  return note ? `${base}：${note}` : base;
}

// 這次邀約狀況要寫成什麼樣的聯絡紀錄（純函式，好驗證）。
// 回傳新的 talks 陣列；不需要寫就回 null。
function inviteTalkUpdate(entry, ev, status, note, date) {
  if (!entry || !ev || status === INVITE_NO_TALK) return null;
  const content = inviteTalkContent(ev, status, note);
  const talks = entry.talks || [];
  // 同一天、同一場活動的邀約紀錄只留最新那一筆：狀態拉來拉去不該洗出一長串。
  // 「同一場」要連日期一起看，不然同名的另一場也會被當成這一場而被洗掉。
  const mine = (t) => t.date === date && isInviteTalkOf(t.content, ev);
  if (talks.some((t) => mine(t) && t.content === content)) return null; // 一模一樣就不用重寫
  return [...talks.filter((t) => !mine(t)), { date, content }];
}

async function logInviteTalk(entryId, status, note) {
  const ev = allEvents.find((x) => x.id === editingEventId);
  const entry = allEntries.find((en) => en.id === entryId);
  const ref = entry && entryRef(entry);
  if (!ref) return; // 身分階梯擋住的人改不動，靜靜略過（規則也會擋）
  const talks = inviteTalkUpdate(entry, ev, status, note, ymd(new Date()));
  if (!talks) return;
  try {
    await updateDoc(ref, {
      talks,
      updatedAt: serverTimestamp(),
      updatedBy: auth.currentUser?.email || null,
    });
  } catch (err) {
    if (err.code !== "permission-denied") console.error("寫入邀約聯絡紀錄失敗", err);
  }
}

async function setInviteStatus(entryId, status) {
  const inv = editingEventInvites.find((i) => i.entryId === entryId);
  if (!inv || inv.status === status) {
    renderInviteList();
    return;
  }
  inv.status = status;
  renderInviteList();
  await persistInvites();
  await logInviteTalk(entryId, status, inv.note);
  const ev = allEvents.find((x) => x.id === editingEventId);
  logUpdate(
    "invite",
    `更新了「${entryName(entryId)}」在「${ev?.name || "活動"}」的邀約狀況：${status}`,
    allEntries.find((en) => en.id === entryId),
    inv.note ? `備註：${inv.note}` : ""
  );
}

// ---------- 邀約備註（在看板下方編輯） ----------
let noteEditingEntryId = null;

function openInviteNoteEditor(entryId) {
  const inv = editingEventInvites.find((i) => i.entryId === entryId);
  if (!inv) return;
  noteEditingEntryId = entryId;
  inviteNoteName.textContent = entryName(entryId) || "（對象已刪除）";
  inviteNoteText.value = inv.note || "";
  // 備註跟狀態常常是一起更新的（「他說可以來」＝備註＋改成已回覆可以），
  // 所以這裡也放狀態，存備註時一起寫進去
  inviteNoteStatus.innerHTML = INVITE_STATUSES.map(
    (s) => `<option value="${escapeHtml(s)}" ${s === inv.status ? "selected" : ""}>${escapeHtml(s)}</option>`
  ).join("");
  inviteNoteEditor.classList.remove("hidden");
  inviteNoteText.focus();
}

function closeInviteNoteEditor() {
  noteEditingEntryId = null;
  inviteNoteEditor.classList.add("hidden");
  inviteNoteText.value = "";
}

inviteNoteSave.addEventListener("click", async () => {
  if (!noteEditingEntryId) return;
  const entryId = noteEditingEntryId;
  const inv = editingEventInvites.find((i) => i.entryId === entryId);
  if (inv) {
    inv.note = inviteNoteText.value.trim();
    if (inviteNoteStatus.value) inv.status = inviteNoteStatus.value;
  }
  closeInviteNoteEditor();
  renderInviteList();
  await persistInvites();
  // 備註常常就是對方的回應，一起記進聯絡紀錄
  if (inv) await logInviteTalk(entryId, inv.status, inv.note);
});

inviteNoteCancel.addEventListener("click", closeInviteNoteEditor);

// ---------- 邀約名單：拖到別框改變狀態 ----------
let dragInviteEntryId = null;

inviteBoard.addEventListener("dragstart", (e) => {
  const chip = e.target.closest(".invite-chip");
  if (!chip) return;
  dragInviteEntryId = chip.dataset.entryId;
  chip.classList.add("dragging");
});

inviteBoard.addEventListener("dragend", (e) => {
  e.target.closest(".invite-chip")?.classList.remove("dragging");
  inviteBoard.querySelectorAll(".invite-col").forEach((c) => c.classList.remove("drop-target"));
  dragInviteEntryId = null;
});

inviteBoard.addEventListener("dragover", (e) => {
  if (!dragInviteEntryId) return;
  const col = e.target.closest(".invite-col");
  if (!col) return;
  e.preventDefault(); // 允許放下
  inviteBoard.querySelectorAll(".invite-col").forEach((c) => c.classList.toggle("drop-target", c === col));
});

inviteBoard.addEventListener("drop", async (e) => {
  const col = e.target.closest(".invite-col");
  if (!col || !dragInviteEntryId) return;
  e.preventDefault();
  const entryId = dragInviteEntryId;
  dragInviteEntryId = null;
  await setInviteStatus(entryId, col.dataset.status);
});

// ---------- 每個人的回應一覽 ----------
// 同一個人的資料散在三個地方：邀約看板（狀況＋備註）、回報結果（有沒有到）、
// 他自己的活動紀錄（當天的反應）。這裡把一場活動的全部回應併成一張表。
const responseSection = document.getElementById("response-section");
const responseSummary = document.getElementById("response-summary");
const responseTable = document.getElementById("response-table");

// 這場活動在某個人的活動紀錄裡的那一筆：名稱要對，日期也要落在活動期間內。
// 光看名稱不行——共修、獻供這種每個月都辦，每一場的紀錄會全部混在一起。
function activityRecordFor(entry, ev) {
  const name = (ev.name || "").trim();
  if (!entry || !name) return null;
  const { start, end } = eventSpan(ev);
  return (
    (entry.activities || []).find((a) => {
      if ((a.activity || "").trim() !== name) return false;
      // 沒寫日期的舊紀錄分不出是哪一場，只有同名只有這一場時才敢算
      if (!a.date) return sameNameEvents(name).length <= 1;
      return !!start && a.date >= start && a.date <= end;
    }) || null
  );
}

// 這場活動相關的聯絡紀錄：活動那幾天寫的，或內容裡點名這場活動的
// （邀約狀況與缺席原因都是這樣自動寫進去的，內容會帶著「活動名稱」）。
// 同名活動有好幾場時，「點名這場活動」就不夠分辨了，還要看日期：
// 邀約紀錄本身帶著活動日期，其餘的則算給日期上最近的那一場。
function eventTalksFor(entry, ev) {
  const name = (ev.name || "").trim();
  const { start, end } = eventSpan(ev);
  return (entry?.talks || [])
    .filter((t) => {
      const content = (t.content || "").trim();
      if (!content) return false;
      const onDay = !!(t.date && start && t.date >= start && t.date <= end);
      if (!name) return onDay;
      const relation = inviteTalkRelation(content, ev);
      if (relation === "this") return true;
      if (relation === "other") return false; // 標明是同名的另一場，不要跟著跑進來
      // 舊的邀約紀錄沒標日期，跟其他紀錄一樣：當天寫的算，不然算給日期上最近的那一場
      if (onDay) return true;
      return content.includes(`「${name}」`) && nearestSameNameEvent(t.date, ev);
    })
    .map((t) => (t.content || "").trim());
}

// 排序：回覆可以 → 活動紀錄裡有他的 → 其餘還在跟進的 → 回覆不行。
// 「預定邀約」只是自己先圈的名字，還沒問過人，所以不列（除非他其實有來）。
function responseOrder(status, hasRecord) {
  if (status === "已回覆可以") return 0;
  if (hasRecord) return 1;
  if (status === "已回覆不行") return 3;
  return 2;
}

function renderResponseTable() {
  const ev = allEvents.find((x) => x.id === editingEventId);
  if (!ev) return;
  const reports = ev.reports || {};

  // 兩個來源：邀約名單，以及活動紀錄裡寫到這場活動的人（沒被邀約也算）
  const byId = new Map();
  editingEventInvites.forEach((inv) => byId.set(inv.entryId, { entryId: inv.entryId, status: inv.status }));
  allEntries.forEach((en) => {
    if (!activityRecordFor(en, ev)) return;
    if (!byId.has(en.id)) byId.set(en.id, { entryId: en.id, status: "" });
  });

  const rows = [...byId.values()]
    .map((r) => {
      const entry = allEntries.find((en) => en.id === r.entryId);
      const record = entry ? activityRecordFor(entry, ev) : null;
      const rep = reports[r.entryId];
      // 當天反應＝活動紀錄的反應 ＋ 那幾天（或點名這場活動）的聯絡紀錄。
      // 兩邊可能寫同一件事，重複的只留一份。
      const lines = [(record?.reaction || "").trim(), ...eventTalksFor(entry, ev)].filter(Boolean);
      const seen = new Set();
      const unique = lines.filter((l) => !seen.has(l) && seen.add(l));
      // 什麼都沒有、但回報說沒來，就寫出原因，免得那一格空著看不出所以然
      if (unique.length === 0 && rep && !rep.came && rep.note) unique.push(`沒來：${rep.note}`);
      return { ...r, hasRecord: !!record, text: unique.join("\n") };
    })
    // 「預定邀約」還沒問過人，除非活動紀錄裡有他（真的來了）才列
    .filter((r) => r.hasRecord || (r.status && r.status !== "預定邀約"))
    .sort(
      (a, b) =>
        responseOrder(a.status, a.hasRecord) - responseOrder(b.status, b.hasRecord) ||
        (entryName(a.entryId) || "").localeCompare(entryName(b.entryId) || "")
    );

  const withRecord = rows.filter((r) => r.hasRecord).length;
  responseSummary.textContent = rows.length ? `（${rows.length} 人・活動紀錄 ${withRecord} 人）` : "";

  if (rows.length === 0) {
    responseTable.innerHTML = `<p class="hint-text">還沒有人回覆，活動紀錄裡也還沒有這場活動。</p>`;
    return;
  }

  responseTable.innerHTML = `
    <table class="response-grid">
      <thead>
        <tr>
          <th>姓名</th>
          <th>當天反應</th>
        </tr>
      </thead>
      <tbody>
        ${rows
          .map(
            (r) => `
            <tr>
              <td>${escapeHtml(entryName(r.entryId) || "（對象已刪除）")}</td>
              <td class="resp-note">${escapeHtml(r.text)}</td>
            </tr>`
          )
          .join("")}
      </tbody>
    </table>`;
}

// ---------- 成全備註 ----------
// 整個單位共用的一塊備忘（一份文字，不是哪一個人的紀錄）：
// units/{unitId}/notes/dao。只在視窗開著時訂閱。
const DAO_NOTE_COLLECTION = "notes";
const DAO_NOTE_DOC = "dao";
const daoNoteBtn = document.getElementById("dao-note-btn");
const daoNoteModal = document.getElementById("dao-note-modal");
const daoNoteText = document.getElementById("dao-note-text");
const daoNoteStatus = document.getElementById("dao-note-status");
const daoNoteWarn = document.getElementById("dao-note-warn");
const daoNoteSave = document.getElementById("dao-note-save");
const daoNoteClose = document.getElementById("dao-note-close");

let unsubDaoNote = null;
let daoNoteLoaded = ""; // 打開（或上次儲存）時看到的內容，用來判斷有沒有動過

function daoNoteDirty() {
  return daoNoteText.value !== daoNoteLoaded;
}

function daoNoteMeta(data) {
  if (!data?.updatedBy && !data?.updatedAt) return "還沒有人寫過。";
  const when = data.updatedAt?.toDate ? updateTimeText(data.updatedAt) : "";
  return `最後更新：${data.updatedBy || "（不明）"}${when ? `・${when}` : ""}`;
}

function openDaoNote() {
  daoNoteModal.classList.remove("hidden");
  daoNoteWarn.classList.add("hidden");
  daoNoteStatus.textContent = "載入中...";
  if (unsubDaoNote) return;
  if (!myUnitId) {
    // 還沒讀到帳號屬於哪個單位（剛登入那一瞬間）：不要去組一條空路徑
    daoNoteStatus.textContent = "";
    daoNoteWarn.textContent = "還在載入單位資料，請稍後再開一次。";
    daoNoteWarn.classList.remove("hidden");
    return;
  }
  unsubDaoNote = onSnapshot(
    unitDoc(DAO_NOTE_COLLECTION, DAO_NOTE_DOC),
    (snap) => {
      const data = snap.data() || {};
      const text = data.text || "";
      daoNoteStatus.textContent = daoNoteMeta(data);
      // 自己正在打字就不要把游標下的東西換掉，只提醒別人也動了這份
      if (!daoNoteDirty()) {
        daoNoteText.value = text;
        daoNoteLoaded = text;
        daoNoteWarn.classList.add("hidden");
      } else if (text !== daoNoteLoaded) {
        daoNoteWarn.textContent =
          "別人剛剛也改了這份備註。你按「儲存」會蓋過他寫的——先把他的內容複製下來再存比較保險（關掉重開就會看到最新版）。";
        daoNoteWarn.classList.remove("hidden");
      }
    },
    (err) => {
      console.error("讀取成全備註失敗", err);
      daoNoteStatus.textContent = "";
      daoNoteWarn.textContent =
        err.code === "permission-denied"
          ? "讀不到成全備註（權限不足）。這是新加的集合，請把 firestore.rules 貼到 Firebase Console 的「規則」再按發布。"
          : `讀取失敗：${err.message}`;
      daoNoteWarn.classList.remove("hidden");
    }
  );
}

function closeDaoNote() {
  if (daoNoteDirty() && !confirm("備註還沒儲存，確定要關掉嗎？")) return;
  daoNoteModal.classList.add("hidden");
  if (unsubDaoNote) unsubDaoNote();
  unsubDaoNote = null;
}

async function saveDaoNote() {
  const text = daoNoteText.value;
  daoNoteSave.disabled = true;
  daoNoteStatus.textContent = "儲存中...";
  try {
    await setDoc(
      unitDoc(DAO_NOTE_COLLECTION, DAO_NOTE_DOC),
      {
        text,
        updatedAt: serverTimestamp(),
        updatedBy: auth.currentUser?.email || null,
      },
      { merge: true }
    );
    daoNoteLoaded = text;
    daoNoteWarn.classList.add("hidden");
    daoNoteStatus.textContent = "已儲存。";
    // 動態只記「誰改了」，內容收在「詳細內容」裡（這份本來就是全單位共用的）
    logUpdate("note", "更新了成全備註", null, text.slice(0, 500));
  } catch (err) {
    daoNoteStatus.textContent = "";
    alert("儲存失敗：" + err.message);
  }
  daoNoteSave.disabled = false;
}

daoNoteBtn.addEventListener("click", openDaoNote);
daoNoteClose.addEventListener("click", closeDaoNote);
daoNoteSave.addEventListener("click", saveDaoNote);
daoNoteModal.addEventListener("click", (e) => {
  if (e.target === daoNoteModal) closeDaoNote();
});

// ---------- 成全策略 ----------
// 一張卡片寫一個策略，把名單上的人放進來，代表成全他要用這個策略。
// 卡片存在 units/{unitId}/strategies，有道務權限的人共同維護（跟活動一樣）。
// 只有頁面開著時才訂閱——平常不需要掛著。
const STRATEGY_COLLECTION = "strategies";
const strategyEventsRow = document.getElementById("strategy-events-row");
const strategyPeopleList = document.getElementById("strategy-people-list");
const strategyPeopleCount = document.getElementById("strategy-people-count");
const strategyCardsEl = document.getElementById("strategy-cards");
const strategySearch = document.getElementById("strategy-search");
const strategyWarn = document.getElementById("strategy-warn");
const strategyAddBtn = document.getElementById("strategy-add-btn");

let strategies = [];
let unsubStrategies = null;
let pickedEntryId = null; // 手機上點選的那一位（拖不動時用點的）

function watchStrategies() {
  if (unsubStrategies || !myUnitId) return;
  strategyWarn.classList.add("hidden");
  unsubStrategies = onSnapshot(
    query(unitCol(STRATEGY_COLLECTION), orderBy("order")),
    (snap) => {
      strategies = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      renderStrategyPage();
    },
    (err) => {
      console.error("讀取成全策略失敗", err);
      strategyWarn.textContent =
        err.code === "permission-denied"
          ? "讀不到成全策略（權限不足）。這是新加的集合，請把 firestore.rules 貼到 Firebase Console 的「規則」再按發布。"
          : `讀取失敗：${err.message}`;
      strategyWarn.classList.remove("hidden");
    }
  );
}

function unwatchStrategies() {
  if (unsubStrategies) unsubStrategies();
  unsubStrategies = null;
  strategies = [];
  pickedEntryId = null;
}

// 左邊那欄：看得到的人，每個人標出已經在幾張策略卡裡。
// 工具列上的成全狀況、歸屬、聯絡人三個篩選一樣算數——那排就在這一頁上方，
// 選了「只顯示已求道」卻沒反應才奇怪；這一頁自己的搜尋框再往下篩一次。
function strategyPeople() {
  const q = strategySearch.value.trim().toLowerCase();
  const statusVal = filterStatus.value;
  const scopeVal = filterScope.value;
  const contactVal = filterContact.value;
  return allEntries.filter((en) => {
    if (statusVal && en.status !== statusVal) return false;
    if (scopeVal && (en._scope || "team") !== scopeVal) return false;
    if (contactVal && !contactsOf(en).includes(contactVal)) return false;
    if (!q) return true;
    return [en.name, en.department, (en.tags || []).join(" ")]
      .filter(Boolean)
      .join(" ")
      .toLowerCase()
      .includes(q);
  });
}

function strategiesOf(entryId) {
  return strategies.filter((s) => (s.entryIds || []).includes(entryId));
}

function renderStrategyEvents() {
  const todayStr = ymd(new Date());
  const list = allEvents
    .filter((ev) => (eventEndDate(ev) || ev.date || "") >= todayStr)
    .sort((a, b) => (a.date || "").localeCompare(b.date || ""));
  strategyEventsRow.innerHTML = list.length
    ? list
        .map((ev) => {
          const yes = (ev.invites || []).filter((i) => i.status === "已回覆可以").length;
          return `
          <div class="strategy-event" data-event-id="${escapeHtml(ev.id)}" title="點一下開啟這場活動">
            <span class="strategy-event-date">${escapeHtml(upcomingDateText(ev.date))}</span>
            <span class="strategy-event-name">${escapeHtml(ev.name || "未命名活動")}</span>
            <span class="strategy-event-meta">${escapeHtml(ev.type || "")}${
              yes ? `・${yes} 人可以` : ""
            }</span>
          </div>`;
        })
        .join("")
    : `<p class="hint-text">接下來沒有已登錄的活動。</p>`;
}

function renderStrategyPeople() {
  if (pageMode !== "strategy") return;
  const people = strategyPeople();
  strategyPeopleCount.textContent = allEntries.length
    ? `（${people.length} / ${allEntries.length}）`
    : "";
  strategyPeopleList.innerHTML = people.length
    ? people
        .map((en) => {
          const inCards = strategiesOf(en.id);
          const h = heat(en);
          return `
          <div class="strategy-person${pickedEntryId === en.id ? " is-picked" : ""}"
               draggable="true" data-entry-id="${escapeHtml(en.id)}" title="拖到右邊的策略卡，或點一下再按卡片上的「放進來」">
            <span class="metric heat-${h.level} strategy-person-heat">${escapeHtml(h.label)}</span>
            <span class="strategy-person-name">${escapeHtml(en.name || "")}</span>
            ${en.department ? `<span class="strategy-person-meta">${escapeHtml(en.department)}</span>` : ""}
            ${inCards.length ? `<span class="strategy-person-tag">${inCards.length} 張卡</span>` : ""}
          </div>`;
        })
        .join("")
    : `<p class="hint-text">沒有符合的人。</p>`;
}

// 每張卡一個顏色：由 id 推出來，所以換位置、重新整理都還是同一色
function strategyColor(id) {
  let h = 0;
  for (const ch of String(id)) h = (h * 31 + ch.charCodeAt(0)) % 997;
  return MEMBER_COLORS[h % MEMBER_COLORS.length];
}

// 這張卡上誰負責成全他：沒特別指定就跟著名單上的主要聯絡人走
// （名單那邊換人，卡片上跟著換；指定過的才固定下來）
function mainContactOf(entryId) {
  return (allEntries.find((en) => en.id === entryId)?.contact || "").trim();
}

function ownerOf(card, entryId) {
  const set = card.owners || {};
  return Object.prototype.hasOwnProperty.call(set, entryId)
    ? set[entryId] || ""
    : mainContactOf(entryId);
}

function ownerOptions(card, entryId) {
  const fallback = mainContactOf(entryId);
  const current = card.owners?.[entryId];
  const names = [...new Set([...usedContacts().map((c) => c.name), current].filter(Boolean))];
  return [
    `<option value="">${escapeHtml(fallback ? `主要聯絡人：${fallback}` : "（未指定）")}</option>`,
    ...names.map(
      (n) =>
        `<option value="${escapeHtml(n)}" ${current === n ? "selected" : ""}>${escapeHtml(n)}</option>`
    ),
  ].join("");
}

function renderStrategyCards() {
  strategyCardsEl.innerHTML = strategies.length
    ? strategies
        .map((s) => {
          const ids = s.entryIds || [];
          const color = strategyColor(s.id);
          const members = ids
            .map((id) => {
              const owner = ownerOf(s, id);
              return `
              <div class="strategy-member" draggable="true" data-entry-id="${escapeHtml(id)}" data-from="${escapeHtml(s.id)}">
                <span class="strategy-member-name">${escapeHtml(entryName(id) || "（對象已刪除）")}</span>
                <select class="strategy-owner${owner ? "" : " is-empty"}" data-card="${escapeHtml(s.id)}" data-entry="${escapeHtml(id)}"
                        title="誰負責成全他（預設帶入名單上的主要聯絡人）">
                  ${ownerOptions(s, id)}
                </select>
                <button type="button" class="strategy-chip-remove" data-remove="${escapeHtml(id)}" data-card="${escapeHtml(s.id)}" title="移出這張卡">×</button>
              </div>`;
            })
            .join("");
          return `
          <div class="strategy-card" data-card-id="${escapeHtml(s.id)}" draggable="true" style="--card-color:${color}">
            <div class="strategy-card-head">
              <span class="strategy-grip" title="拖這裡可以換位置">⠿</span>
              <textarea class="strategy-title" rows="1" data-card="${escapeHtml(s.id)}" draggable="false"
                        placeholder="這個策略叫什麼">${escapeHtml(s.title || "")}</textarea>
              <span class="strategy-card-count">${ids.length}</span>
              <button type="button" class="strategy-card-del" data-delete-card="${escapeHtml(s.id)}" title="刪除這張卡">×</button>
            </div>
            <textarea class="strategy-note" rows="1" data-card="${escapeHtml(s.id)}" draggable="false"
                      placeholder="怎麼做（選填）">${escapeHtml(s.note || "")}</textarea>
            <div class="strategy-card-people">${
              members || `<span class="strategy-card-empty">把左邊的人拖進來</span>`
            }</div>
            ${
              pickedEntryId
                ? `<div class="strategy-card-foot"><button type="button" class="btn-secondary btn-small" data-drop-picked="${escapeHtml(s.id)}">放進來：${escapeHtml(entryName(pickedEntryId) || "")}</button></div>`
                : ""
            }
          </div>`;
        })
        .join("")
    : `<p class="hint-text">還沒有策略卡，按上面的「＋ 新增策略卡」開一張。</p>`;
  // 文字框長到剛好放得下內容：標題與做法都不該把字切掉
  strategyCardsEl.querySelectorAll(".strategy-title, .strategy-note").forEach(autoGrow);
}

// textarea 跟著內容長高（先歸零再量，縮短時才收得回來）。
// 全站是 border-box，height 設的是連框線在內的高度，
// 所以要把上下框線補回去，不然每次都差一點、字就被切掉。
function autoGrow(el) {
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
}

function renderStrategyPage() {
  if (pageMode !== "strategy") return;
  renderStrategyEvents();
  renderStrategyPeople();
  renderStrategyCards();
}

async function addStrategyCard() {
  try {
    await addDoc(unitCol(STRATEGY_COLLECTION), {
      title: "",
      note: "",
      entryIds: [],
      order: strategies.length,
      createdAt: serverTimestamp(),
      createdBy: auth.currentUser?.email || null,
    });
  } catch (err) {
    alert("新增策略卡失敗：" + err.message);
  }
}

async function saveStrategy(cardId, patch) {
  try {
    await updateDoc(unitDoc(STRATEGY_COLLECTION, cardId), {
      ...patch,
      updatedAt: serverTimestamp(),
      updatedBy: auth.currentUser?.email || null,
    });
  } catch (err) {
    alert("儲存策略卡失敗：" + err.message);
  }
}

// 放進某張卡：同一個人可以在好幾張卡裡（一個人本來就可能有好幾套做法），
// 但同一張卡不重複。從別張卡拖過來就是搬家。
async function dropIntoCard(cardId, entryId, fromCardId = null) {
  const card = strategies.find((s) => s.id === cardId);
  if (!card || !entryId) return;
  if (fromCardId && fromCardId !== cardId) {
    const from = strategies.find((s) => s.id === fromCardId);
    if (from) {
      await saveStrategy(fromCardId, {
        entryIds: (from.entryIds || []).filter((id) => id !== entryId),
      });
    }
  }
  if ((card.entryIds || []).includes(entryId)) return;
  await saveStrategy(cardId, { entryIds: [...(card.entryIds || []), entryId] });
  logUpdate(
    "entry",
    `把「${entryName(entryId)}」放進成全策略「${card.title || "未命名策略"}」`,
    allEntries.find((en) => en.id === entryId)
  );
}

strategyAddBtn.addEventListener("click", addStrategyCard);
strategySearch.addEventListener("input", renderStrategyPeople);

// 點一下選人（手機上拖不動時用這條路），再點卡片上的「放進來」
strategyPeopleList.addEventListener("click", (e) => {
  const person = e.target.closest(".strategy-person");
  if (!person) return;
  pickedEntryId = pickedEntryId === person.dataset.entryId ? null : person.dataset.entryId;
  renderStrategyPeople();
  renderStrategyCards();
});

strategyCardsEl.addEventListener("click", async (e) => {
  const del = e.target.closest("[data-delete-card]");
  if (del) {
    const card = strategies.find((s) => s.id === del.dataset.deleteCard);
    if (!confirm(`確定要刪除策略卡「${card?.title || "未命名策略"}」嗎？`)) return;
    try {
      await deleteDoc(unitDoc(STRATEGY_COLLECTION, del.dataset.deleteCard));
    } catch (err) {
      alert("刪除失敗：" + err.message);
    }
    return;
  }
  const remove = e.target.closest("[data-remove]");
  if (remove) {
    const card = strategies.find((s) => s.id === remove.dataset.card);
    if (!card) return;
    await saveStrategy(card.id, {
      entryIds: (card.entryIds || []).filter((id) => id !== remove.dataset.remove),
    });
    return;
  }
  const drop = e.target.closest("[data-drop-picked]");
  if (drop && pickedEntryId) {
    const entryId = pickedEntryId;
    pickedEntryId = null;
    await dropIntoCard(drop.dataset.dropPicked, entryId);
    renderStrategyPeople();
    renderStrategyCards();
  }
});

// 標題與做法：改完離開欄位就存
strategyCardsEl.addEventListener("change", (e) => {
  const title = e.target.closest(".strategy-title");
  if (title) {
    saveStrategy(title.dataset.card, { title: title.value.trim() });
    return;
  }
  const note = e.target.closest(".strategy-note");
  if (note) {
    saveStrategy(note.dataset.card, { note: note.value.trim() });
    return;
  }
  // 誰負責成全他：空字串＝沿用名單上的主要聯絡人（不另外記）
  const owner = e.target.closest(".strategy-owner");
  if (owner) {
    const card = strategies.find((s) => s.id === owner.dataset.card);
    if (!card) return;
    const owners = { ...(card.owners || {}) };
    if (owner.value) owners[owner.dataset.entry] = owner.value;
    else delete owners[owner.dataset.entry];
    saveStrategy(card.id, { owners });
  }
});

// 打字時就跟著長高，不要等重畫
strategyCardsEl.addEventListener("input", (e) => {
  const box = e.target.closest(".strategy-title, .strategy-note");
  if (box) autoGrow(box);
});

// 標題按 Enter 就當作填完，不要換行
strategyCardsEl.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.isComposing && e.target.closest(".strategy-title")) {
    e.preventDefault();
    e.target.blur();
  }
});

// 點上面的活動小卡：直接開那場活動的邀約看板（跟活動提醒的「安排邀約」同一條路）
strategyEventsRow.addEventListener("click", (e) => {
  const card = e.target.closest("[data-event-id]");
  if (!card) return;
  const ev = allEvents.find((x) => x.id === card.dataset.eventId);
  if (!ev) return;
  resetEventForm();
  calCursor = firstOfMonth(new Date(ev.date + "T00:00:00"));
  renderCalendar();
  eventsModal.classList.remove("hidden");
  startEditEvent(ev);
});

// ---------- 成全策略：拖曳 ----------
let strategyDrag = null; // 正在拖的人 { entryId, from }
let cardDragId = null; // 正在搬位置的策略卡
let gripPressed = false; // 這次按下去的位置是不是卡片左上角那個把手

// 卡片整張 draggable，但只有從把手按下去才算搬卡片——
// 不然在卡片上隨便一拖就會變成搬卡片，裡面的名字反而拖不動。
strategyCardsEl.addEventListener("pointerdown", (e) => {
  gripPressed = !!(e.target instanceof Element && e.target.closest(".strategy-grip"));
});

function startCardDrag(e) {
  const card = e.target.closest(".strategy-card");
  if (!card || card !== e.target) return false; // 事件來自卡片裡面的東西，不是卡片本身
  if (!gripPressed) {
    e.preventDefault(); // 沒抓把手就不給拖
    return false;
  }
  cardDragId = card.dataset.cardId;
  card.classList.add("dragging");
  e.dataTransfer?.setData("text/plain", cardDragId);
  return true;
}

// 照目前畫面上的順序把 order 寫回去
async function persistStrategyOrder() {
  const ids = [...strategyCardsEl.querySelectorAll(".strategy-card")].map((c) => c.dataset.cardId);
  try {
    await Promise.all(
      ids
        .map((id, index) => {
          const card = strategies.find((s) => s.id === id);
          return card && card.order !== index
            ? updateDoc(unitDoc(STRATEGY_COLLECTION, id), { order: index })
            : null;
        })
        .filter(Boolean)
    );
  } catch (err) {
    alert("策略卡順序儲存失敗：" + err.message);
  }
}

function startStrategyDrag(e) {
  const chip = e.target.closest(".strategy-person, .strategy-member");
  if (!chip) return;
  strategyDrag = { entryId: chip.dataset.entryId, from: chip.dataset.from || null };
  chip.classList.add("dragging");
  e.dataTransfer?.setData("text/plain", chip.dataset.entryId);
}

function endStrategyDrag(e) {
  e.target.closest(".strategy-person, .strategy-member")?.classList.remove("dragging");
  strategyDrag = null;
  strategyCardsEl
    .querySelectorAll(".strategy-card")
    .forEach((c) => c.classList.remove("drop-target"));
}

strategyPeopleList.addEventListener("dragstart", startStrategyDrag);
strategyPeopleList.addEventListener("dragend", endStrategyDrag);
strategyCardsEl.addEventListener("dragstart", (e) => {
  if (startCardDrag(e)) return;
  startStrategyDrag(e);
});
strategyCardsEl.addEventListener("dragend", async (e) => {
  if (cardDragId) {
    e.target.closest(".strategy-card")?.classList.remove("dragging");
    cardDragId = null;
    gripPressed = false;
    await persistStrategyOrder();
    return;
  }
  endStrategyDrag(e);
});

strategyCardsEl.addEventListener("dragover", (e) => {
  const card = e.target.closest(".strategy-card");
  if (!card) return;
  // 搬卡片：照滑鼠位置把它插到別張前面或後面
  if (cardDragId) {
    const dragging = strategyCardsEl.querySelector(".strategy-card.dragging");
    if (!dragging || dragging === card) return;
    e.preventDefault();
    const box = card.getBoundingClientRect();
    const sameRow = e.clientY >= box.top && e.clientY <= box.bottom;
    const before = sameRow
      ? e.clientX < box.left + box.width / 2
      : e.clientY < box.top + box.height / 2;
    strategyCardsEl.insertBefore(dragging, before ? card : card.nextSibling);
    return;
  }
  if (!strategyDrag) return;
  e.preventDefault();
  strategyCardsEl
    .querySelectorAll(".strategy-card")
    .forEach((c) => c.classList.toggle("drop-target", c === card));
});

strategyCardsEl.addEventListener("drop", async (e) => {
  const card = e.target.closest(".strategy-card");
  if (!card || !strategyDrag) return;
  e.preventDefault();
  const { entryId, from } = strategyDrag;
  strategyDrag = null;
  card.classList.remove("drop-target");
  await dropIntoCard(card.dataset.cardId, entryId, from);
});

// ---------- 活動照片 ----------
// 存在 units/{unitId}/events/{eventId}/photos/{photoId}，一張一份文件。
// 沒有動用 Firebase Storage：那要另外開通、另一套規則；照片先在瀏覽器縮到
// 「看得清楚臉」的大小（長邊 1280、JPEG）再存成 data URL，一張約 100–250KB，
// 遠低於 Firestore 單一文件 1MB 的上限。開啟活動時才讀，不做即時訂閱。
const PHOTO_MAX_EDGE = 1280;
const PHOTO_MAX_BYTES = 700 * 1024; // 留餘裕給其他欄位
const photoSection = document.getElementById("photo-section");
const photoInput = document.getElementById("photo-input");
const photoGrid = document.getElementById("photo-grid");
const photoCount = document.getElementById("photo-count");
const photoStatus = document.getElementById("photo-status");
const photoViewer = document.getElementById("photo-viewer");
const photoViewerImg = document.getElementById("photo-viewer-img");
const photoViewerCaption = document.getElementById("photo-viewer-caption");
const photoViewerClose = document.getElementById("photo-viewer-close");

let eventPhotos = []; // 目前這個活動的照片

function photoCol(eventId) {
  return collection(db, "units", myUnitId, EVENTS_COLLECTION, eventId, "photos");
}

// 縮圖：長邊不超過 PHOTO_MAX_EDGE，太大就一路降品質，直到塞得進一份文件
async function shrinkImage(file) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, PHOTO_MAX_EDGE / Math.max(bitmap.width, bitmap.height));
  const w = Math.round(bitmap.width * scale);
  const h = Math.round(bitmap.height * scale);
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  canvas.getContext("2d").drawImage(bitmap, 0, 0, w, h);
  bitmap.close?.();
  for (const quality of [0.72, 0.6, 0.5, 0.4]) {
    const dataUrl = canvas.toDataURL("image/jpeg", quality);
    if (dataUrl.length <= PHOTO_MAX_BYTES) return { dataUrl, w, h };
  }
  return null; // 壓到最後還是太大（極少見），交給呼叫端說明
}

async function loadEventPhotos(eventId) {
  eventPhotos = [];
  renderPhotos();
  if (!eventId) return;
  try {
    const snap = await getDocs(photoCol(eventId));
    eventPhotos = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (a.uploadedAt?.toMillis?.() ?? 0) - (b.uploadedAt?.toMillis?.() ?? 0));
  } catch (err) {
    if (err.code !== "permission-denied") console.error("讀取活動照片失敗", err);
  }
  renderPhotos();
}

function renderPhotos() {
  photoCount.textContent = eventPhotos.length ? `${eventPhotos.length} 張` : "";
  photoGrid.innerHTML = eventPhotos.length
    ? eventPhotos
        .map(
          (p, i) => `
        <figure class="photo-item">
          <img src="${p.dataUrl}" alt="活動照片 ${i + 1}" data-photo-view="${escapeHtml(p.id)}" loading="lazy" />
          <button type="button" class="photo-remove" data-photo-del="${escapeHtml(p.id)}"
            title="刪除這張" aria-label="刪除這張照片">×</button>
        </figure>`
        )
        .join("")
    : `<p class="hint-text">還沒有照片。</p>`;
}

photoInput.addEventListener("change", async () => {
  const files = [...photoInput.files].filter((f) => f.type.startsWith("image/"));
  photoInput.value = ""; // 同一張再選一次也要能觸發
  if (!files.length || !editingEventId) return;

  let done = 0;
  const failed = [];
  for (const file of files) {
    photoStatus.textContent = `處理中 ${done + 1}/${files.length}...`;
    try {
      const shrunk = await shrinkImage(file);
      if (!shrunk) {
        failed.push(`${file.name}（壓縮後仍過大）`);
        continue;
      }
      await addDoc(photoCol(editingEventId), {
        ...shrunk,
        name: file.name || "",
        uploadedAt: serverTimestamp(),
        uploadedBy: auth.currentUser?.email || null,
      });
      done += 1;
    } catch (err) {
      failed.push(`${file.name}：${err.code || err.message}`);
    }
  }
  photoStatus.textContent = [
    done ? `已上傳 ${done} 張` : "",
    failed.length ? `${failed.length} 張失敗（${failed[0]}）` : "",
  ]
    .filter(Boolean)
    .join("，");
  await loadEventPhotos(editingEventId);
});

photoGrid.addEventListener("click", async (e) => {
  const del = e.target.closest("[data-photo-del]");
  if (del) {
    if (!confirm("確定要刪除這張照片嗎？此動作無法復原。")) return;
    try {
      await deleteDoc(doc(db, "units", myUnitId, EVENTS_COLLECTION, editingEventId, "photos", del.dataset.photoDel));
      await loadEventPhotos(editingEventId);
      photoStatus.textContent = "已刪除一張照片。";
    } catch (err) {
      photoStatus.textContent = "刪除失敗：" + err.message;
    }
    return;
  }
  const view = e.target.closest("[data-photo-view]");
  if (!view) return;
  const photo = eventPhotos.find((p) => p.id === view.dataset.photoView);
  if (!photo) return;
  photoViewerImg.src = photo.dataUrl;
  photoViewerCaption.textContent = [photo.name, photo.uploadedBy].filter(Boolean).join(" ・ ");
  photoViewer.classList.add("is-stacked");
  photoViewer.classList.remove("hidden");
});

photoViewerClose.addEventListener("click", () => photoViewer.classList.add("hidden"));
photoViewer.addEventListener("click", (e) => {
  if (e.target === photoViewer) photoViewer.classList.add("hidden");
});

// ---------- AI 建議邀約：挑出適合這個活動的對象，加進「預定邀約」 ----------
aiInviteBtn.addEventListener("click", async () => {
  const ev = allEvents.find((x) => x.id === editingEventId);
  if (!ev) return;

  // 會把名單送去給 AI、也要跑一陣子，先問過再說
  const invitedCount = editingEventInvites.length;
  const pool = allEntries.filter(
    (en) => !editingEventInvites.some((i) => i.entryId === en.id)
  ).length;
  if (
    !confirm(
      `要請 AI 從還沒邀約的 ${pool} 位裡挑人推薦嗎？\n\n` +
        `活動：${ev.name || "（未命名）"}\n` +
        `目前邀約名單已有 ${invitedCount} 位。\n\n` +
        "系統會把這些人的背景與紀錄（去識別化後）送給 AI 判斷，跑起來要等一下子。\n" +
        "AI 推薦的人會直接加進「預定邀約」，你可以再自行調整。"
    )
  ) {
    return;
  }

  inviteAiStatus.textContent = "AI 分析中，請稍候...";
  aiInviteBtn.disabled = true;
  try {
    const apiKey = await getSharedApiKey();
    if (!apiKey) {
      throw new Error(
        "尚未設定共用 API Key。請管理員到 Firebase Console 的 Firestore 建立 config 集合下的 ai 文件，欄位 anthropicApiKey 填入 Key（詳見 README）。"
      );
    }
    // 只把「還沒加進邀約名單」的人送給 AI；用 ref 對應回來，避免同名混淆
    const invited = new Set(editingEventInvites.map((i) => i.entryId));
    const candidates = allEntries.filter((en) => !invited.has(en.id));
    if (candidates.length === 0) {
      inviteAiStatus.textContent = "名單上的人都已經在邀約名單裡了。";
      return;
    }
    const { forward } = buildNameMap();
    const roster = candidates.map((en, i) => ({ ref: i + 1, ...maskEntry(en, forward) }));
    const result = await suggestInvitees(
      apiKey,
      {
        name: maskNames(ev.name, forward),
        date: ev.date,
        endDate: ev.endDate,
        type: ev.type,
      },
      roster
    );

    const added = [];
    (result.invitees || []).forEach((s) => {
      const cand = candidates[s.ref - 1];
      if (!cand || editingEventInvites.some((i) => i.entryId === cand.id)) return;
      editingEventInvites.push({ entryId: cand.id, status: "預定邀約" });
      added.push(`${cand.name}（${s.reason}）`);
    });

    if (added.length === 0) {
      inviteAiStatus.textContent = "AI 認為目前名單中沒有特別適合這個活動的對象。";
      return;
    }
    renderInviteList();
    await persistInvites();
    inviteAiStatus.textContent = `已加入預定邀約：${added.join("、")}`;
  } catch (err) {
    inviteAiStatus.textContent = aiErrorMessage(err, "AI 建議失敗");
  } finally {
    aiInviteBtn.disabled = false;
  }
});

// 點月曆：點活動→編輯；點空白日期格→帶入該天為開始日期，方便新增
calendarEl.addEventListener("click", (e) => {
  const chip = e.target.closest(".cal-event");
  if (chip) {
    const ev = allEvents.find((x) => x.id === chip.dataset.id);
    if (ev) startEditEvent(ev);
    return;
  }
  // 點空白日期格：正在編輯某個活動的話先退回新增模式，
  // 不然會以為自己在開新活動，其實是在改舊的那一筆。
  const cell = e.target.closest(".cal-cell[data-day]");
  if (!cell) return;
  if (editingEventId) resetEventForm();
  newEventDate.value = cell.dataset.day;
  newEventName.focus();
});

function validEventInput() {
  const name = newEventName.value.trim();
  const date = newEventDate.value;
  const endDate = newEventEndDate.value;
  if (!name || !date) {
    (!date ? newEventDate : newEventName).focus();
    return null;
  }
  if (endDate && endDate < date) {
    alert("結束日期不能早於開始日期。");
    newEventEndDate.focus();
    return null;
  }
  return { name, date, endDate, type: newEventType.value };
}

addEventBtn.addEventListener("click", async () => {
  const data = validEventInput();
  if (!data) return;
  try {
    await addDoc(unitCol(EVENTS_COLLECTION), {
      ...data,
      invites: [],
      createdAt: serverTimestamp(),
      createdBy: auth.currentUser?.email || null,
    });
    logUpdate("event", `新增了活動「${data.name}」（${data.date}${data.type ? `・${data.type}` : ""}）`);
    resetEventForm();
  } catch (err) {
    alert("新增活動失敗：" + err.message);
  }
});

saveEventBtn.addEventListener("click", async () => {
  if (!editingEventId) return;
  const data = validEventInput();
  if (!data) return;
  try {
    await updateDoc(unitDoc(EVENTS_COLLECTION, editingEventId), {
      ...data,
      updatedAt: serverTimestamp(),
      updatedBy: auth.currentUser?.email || null,
    });
    logUpdate("event", `更新了活動「${data.name}」的資料`);
    resetEventForm();
  } catch (err) {
    alert("儲存活動失敗：" + err.message);
  }
});

deleteEventBtn.addEventListener("click", async () => {
  if (!editingEventId) return;
  const photos = eventPhotos.length;
  if (
    !confirm(
      `確定刪除活動「${newEventName.value.trim()}」？` +
        (photos ? `

會連同 ${photos} 張照片一起刪掉。` : "")
    )
  ) {
    return;
  }
  const eventId = editingEventId;
  try {
    // 子集合不會跟著父文件刪掉，照片要自己清，不然變成看不到卻還佔空間的孤兒
    await Promise.all(
      eventPhotos.map((p) =>
        deleteDoc(doc(db, "units", myUnitId, EVENTS_COLLECTION, eventId, "photos", p.id))
      )
    );
    await deleteDoc(unitDoc(EVENTS_COLLECTION, eventId));
    logUpdate("event", `刪除了活動「${newEventName.value.trim()}」`);
    resetEventForm();
  } catch (err) {
    alert("刪除活動失敗：" + err.message);
  }
});

cancelEditBtn.addEventListener("click", resetEventForm);

calPrevBtn.addEventListener("click", () => {
  calCursor = new Date(calCursor.getFullYear(), calCursor.getMonth() - 1, 1);
  renderCalendar();
});
calNextBtn.addEventListener("click", () => {
  calCursor = new Date(calCursor.getFullYear(), calCursor.getMonth() + 1, 1);
  renderCalendar();
});
calTodayBtn.addEventListener("click", () => {
  calCursor = firstOfMonth(new Date());
  renderCalendar();
});

eventsManageBtn.addEventListener("click", () => {
  resetEventForm();
  calCursor = firstOfMonth(new Date());
  renderCalendar();
  eventsModal.classList.remove("hidden");
  // 邀約要挑得到全單位的人，不受身分階梯限制，所以先把姓名索引拉最新的
  loadRosterNames().then(() => {
    if (editingEventId) renderInviteList();
  });
});
eventsCloseBtn.addEventListener("click", () => eventsModal.classList.add("hidden"));
eventsModal.addEventListener("click", (e) => {
  if (e.target === eventsModal) eventsModal.classList.add("hidden");
});

// ---------- AI 成全建議 ----------
let aiModalEntryId = null;
let aiLastSuggestion = null;

function aiErrorMessage(err, prefix) {
  if (err?.status === 401) {
    return "共用 API Key 無效或已過期，請管理員到 Firestore 的 config/ai 文件更新 anthropicApiKey。";
  }
  if (err?.status === 400 && /credit|balance/i.test(err?.message || "")) {
    return "Anthropic 帳戶額度不足，請管理員到 console.anthropic.com 儲值。";
  }
  if (err?.status === 429) {
    return "請求太頻繁或額度不足，請稍後再試。";
  }
  return `${prefix}：` + (err?.message || err);
}

function openAiModal(entry) {
  aiModalEntryId = entry.id;
  aiLastSuggestion = null;
  aiModalName.textContent = entry.name || "";
  aiGuidance.value = entry.strategy || ""; // 預設帶入目前的一句話策略方向，可自行修改
  aiError.textContent = "";
  aiResult.classList.add("hidden");
  aiLoading.classList.add("hidden");
  aiGenerateBtn.disabled = false;
  aiModal.classList.remove("hidden");
}

function closeAiModal() {
  aiModal.classList.add("hidden");
  aiModalEntryId = null;
}

aiGenerateBtn.addEventListener("click", async () => {
  const entry = allEntries.find((en) => en.id === aiModalEntryId);
  if (!entry) return;

  aiError.textContent = "";
  aiResult.classList.add("hidden");
  aiLoading.classList.remove("hidden");
  aiGenerateBtn.disabled = true;

  try {
    // 共用 Key 存在 Firestore config/ai，由安全規則保護
    const apiKey = await getSharedApiKey();
    if (!apiKey) {
      throw new Error(
        "尚未設定共用 API Key。請管理員到 Firebase Console 的 Firestore 建立 config 集合下的 ai 文件，欄位 anthropicApiKey 填入 Key（詳見 README）。"
      );
    }
    // 送 AI 前把姓名/聯絡人（含背景等欄位裡提到的名單成員）換成代號；AI 回覆後再換回真名
    const { forward, reverse } = buildNameMap();
    const suggestion = await generateSuggestion(
      apiKey,
      maskEntry(entry, forward),
      maskNames(aiGuidance.value.trim(), forward),
      maskedUpcomingEvents(forward)
    );
    aiLastSuggestion = {
      strategy: unmaskNames(suggestion.strategy, reverse),
      method: unmaskNames(suggestion.method, reverse),
      recommendedActivity: unmaskNames(suggestion.recommendedActivity || "", reverse),
    };
    aiResultStrategy.textContent = aiLastSuggestion.strategy;
    aiResultMethod.textContent = aiLastSuggestion.method;
    aiResultActivity.textContent = aiLastSuggestion.recommendedActivity || "（近期無合適活動）";
    aiResult.classList.remove("hidden");
  } catch (err) {
    aiError.textContent = aiErrorMessage(err, "產生建議失敗");
  } finally {
    aiLoading.classList.add("hidden");
    aiGenerateBtn.disabled = false;
  }
});

aiApplyBtn.addEventListener("click", async () => {
  if (!aiLastSuggestion || !aiModalEntryId) return;
  try {
    await updateDoc(entryRef(aiModalEntryId), {
      strategy: aiLastSuggestion.strategy,
      method: aiLastSuggestion.method,
      recommendedActivity: aiLastSuggestion.recommendedActivity || "",
      updatedAt: serverTimestamp(),
      updatedBy: auth.currentUser?.email || null,
    });
    closeAiModal();
  } catch (err) {
    aiError.textContent = "套用失敗：" + err.message;
  }
});

aiCloseBtn.addEventListener("click", closeAiModal);
aiModal.addEventListener("click", (e) => {
  if (e.target === aiModal) closeAiModal();
});

// ---------- AI Agent 聊天室（可看到整份去識別化名單） ----------
// 對話紀錄存在 units/{unitId}/chatHistories/{uid}，每位使用者一份、只有本人讀得到，
// 重新整理或換裝置都還在。內容以真名保存（與名單同等級的資料，受同一份安全規則保護）。
let chatHistory = [];
let chatBusy = false;

async function loadChatHistory() {
  const uid = auth.currentUser?.uid;
  if (!uid) return;
  try {
    const snap = await getDoc(unitDoc(CHAT_COLLECTION, uid));
    chatHistory = snap.exists() ? snap.data().messages || [] : [];
  } catch (err) {
    console.error(err);
    chatHistory = [];
  }
  renderChat();
}

async function saveChatHistory() {
  const uid = auth.currentUser?.uid;
  if (!uid) return;
  try {
    await setDoc(unitDoc(CHAT_COLLECTION, uid), {
      messages: chatHistory,
      updatedAt: serverTimestamp(),
      updatedBy: auth.currentUser?.email || null,
    });
  } catch (err) {
    console.error(err);
  }
}

function renderChat() {
  chatMessages.innerHTML =
    '<div class="chat-msg chat-msg-assistant">你好！我能看到整份成全名單，可以問我：誰適合邀約參加法會、某位對象下一步怎麼做、整體的優先順序建議等等。</div>';
  chatHistory.forEach((m) => {
    const div = document.createElement("div");
    div.className = m.role === "user" ? "chat-msg chat-msg-user" : "chat-msg chat-msg-assistant";
    div.textContent = m.content;
    chatMessages.appendChild(div);
  });
  if (chatBusy) {
    const typing = document.createElement("div");
    typing.className = "chat-msg chat-msg-assistant chat-typing";
    typing.textContent = "思考中...";
    chatMessages.appendChild(typing);
  }
  chatMessages.scrollTop = chatMessages.scrollHeight;
}

// 在聊天室裡用講的記活動紀錄：「代號3 來 9/6 的廣結善緣，反應是很開心」
// → 寫進那個人的活動紀錄。
// **同一場、同一天已經有紀錄就不覆蓋**，把新的反應補在原本那句後面——
// 紀錄是別人一句一句累積下來的，蓋掉就沒了。
function appendActivityRecord(entry, { date, activity, reaction }) {
  const activities = [...(entry.activities || [])];
  const name = (activity || "").trim();
  const note = (reaction || "").trim();
  const i = activities.findIndex(
    (a) => (a.activity || "").trim() === name && (a.date || "") === date
  );
  if (i < 0) {
    activities.push({ activity: name, date, reaction: note });
    return { activities, appended: false };
  }
  const old = (activities[i].reaction || "").trim();
  if (!note || old.includes(note)) return null; // 沒有新東西可補
  activities[i] = { ...activities[i], reaction: old ? `${old}\n${note}` : note };
  return { activities, appended: true };
}

async function applyChatActivityUpdates(updates, reverse) {
  const done = [];
  for (const u of updates || []) {
    const entry = allEntries[Number(u.personRef) - 1];
    const ref = entry && entryRef(entry);
    // 認不出是誰、或那一筆我改不動（身分階梯）就跳過，不要假裝寫進去了
    if (!ref || !u.date || !u.activity) continue;
    const activity = unmaskNames(u.activity, reverse);
    const reaction = unmaskNames(u.reaction || "", reverse);
    const result = appendActivityRecord(entry, { date: u.date, activity, reaction });
    if (!result) continue;
    try {
      await updateDoc(ref, {
        activities: result.activities,
        updatedAt: serverTimestamp(),
        updatedBy: auth.currentUser?.email || null,
      });
      done.push(`${entry.name} ${u.date} ${activity}${result.appended ? "（補述）" : ""}`);
      logUpdate(
        "activity",
        `用 AI 聊天室${result.appended ? "補述" : "記"}了「${entry.name}」的活動紀錄：${u.date} ${activity}`,
        entry,
        reaction ? `反應：${reaction}` : ""
      );
    } catch (err) {
      if (err.code !== "permission-denied") console.error("寫入活動紀錄失敗", err);
    }
  }
  return done;
}

async function sendChatMessage() {
  const raw = chatInput.value.trim();
  if (!raw || chatBusy) return;

  chatError.textContent = "";
  // 聊天紀錄以「真名」保存並顯示；送 API 時才整份換成代號，AI 回覆再換回真名。
  chatHistory.push({ role: "user", content: raw });
  chatInput.value = "";
  chatBusy = true;
  chatSendBtn.disabled = true;
  renderChat();

  try {
    const apiKey = await getSharedApiKey();
    if (!apiKey) {
      throw new Error(
        "尚未設定共用 API Key。請管理員到 Firebase Console 的 Firestore 建立 config 集合下的 ai 文件，欄位 anthropicApiKey 填入 Key（詳見 README）。"
      );
    }
    const { forward, reverse } = buildNameMap();
    const roster = allEntries.map((entry) => maskEntry(entry, forward));
    const apiHistory = chatHistory.map((m) => ({
      role: m.role,
      content: maskNames(m.content, forward),
    }));
    const { reply, activityUpdates } = await chatWithAgent(
      apiKey,
      roster,
      apiHistory,
      maskedUpcomingEvents(forward),
      ymd(new Date())
    );
    // 使用者用講的記活動紀錄：AI 整理出來之後由這裡實際寫進名單
    const written = await applyChatActivityUpdates(activityUpdates, reverse);
    const note = written.length ? `\n\n（已寫入：${written.join("；")}）` : "";
    chatHistory.push({ role: "assistant", content: unmaskNames(reply, reverse) + note });
    await saveChatHistory();
  } catch (err) {
    chatHistory.pop(); // 失敗時移除剛送出的訊息，讓使用者修正後重送
    chatInput.value = raw;
    chatError.textContent = aiErrorMessage(err, "傳送失敗");
  } finally {
    chatBusy = false;
    chatSendBtn.disabled = false;
    renderChat();
    chatInput.focus();
  }
}

chatFab.addEventListener("click", () => {
  chatPanel.classList.toggle("hidden");
  if (!chatPanel.classList.contains("hidden")) chatInput.focus();
});
chatCloseBtn.addEventListener("click", () => chatPanel.classList.add("hidden"));
chatClearBtn.addEventListener("click", async () => {
  chatHistory = [];
  chatError.textContent = "";
  renderChat();
  await saveChatHistory();
});
chatSendBtn.addEventListener("click", sendChatMessage);
chatInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.isComposing) sendChatMessage();
});
