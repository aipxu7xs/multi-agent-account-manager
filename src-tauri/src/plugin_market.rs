//! DSH 插件市场：拉取社区索引、检索、一键安装。
//!
//! 数据源：https://awesome-dsh-plugin.com/plugins.json（约 22MB，15000+ 条）。
//! 策略：整份索引缓存在应用数据目录，只在用户点「更新索引」时重新下载；
//! 查询走内存缓存（按文件 mtime 失效），前端只拿分页结果，不把 22MB 丢进 webview。

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, SystemTime};

const MARKET_URL: &str = "https://awesome-dsh-plugin.com/plugins.json";
const CACHE_FILE: &str = "plugin-market.json";
/// 单次查询返回上限，防止前端一次拿太多。
const MAX_LIMIT: usize = 100;

#[derive(Serialize, Clone, Default)]
pub struct MarketStatus {
  pub cached: bool,
  /// 索引里的插件总数
  pub total: usize,
  /// 数据源标注的更新时间
  pub updated: String,
  /// 本地缓存文件大小（字节）
  pub bytes: u64,
  /// 缓存写入时间（毫秒时间戳），0 表示没有缓存
  pub fetched_at_ms: u64,
}

#[derive(Serialize, Clone)]
pub struct MarketItem {
  pub name: String,
  pub owner: String,
  pub url: String,
  pub page: String,
  pub category: String,
  pub description: String,
  pub npm: String,
  pub version: String,
  pub stars: i64,
  pub downloads: i64,
  pub install: String,
}

#[derive(Serialize, Clone)]
pub struct MarketPage {
  pub total_matched: usize,
  pub offset: usize,
  pub items: Vec<MarketItem>,
}

#[derive(Serialize, Clone)]
pub struct MarketCategory {
  pub id: String,
  pub label: String,
  pub count: usize,
}

// ---------- 内部结构 ----------

#[derive(Deserialize, Clone)]
struct RawDesc {
  #[serde(default)]
  zh: String,
  #[serde(default)]
  en: String,
}

#[derive(Deserialize, Clone)]
struct RawItem {
  #[serde(default)]
  name: String,
  #[serde(default)]
  owner: String,
  #[serde(default)]
  url: String,
  #[serde(default)]
  page: String,
  #[serde(default)]
  category: String,
  #[serde(default)]
  description: Option<RawDesc>,
  /// 社区索引里这三个字段存在 null，必须用 Option 才能解析。
  #[serde(default)]
  npm: Option<String>,
  #[serde(default)]
  version: Option<String>,
  #[serde(default)]
  stars: Option<i64>,
  #[serde(default)]
  downloads: Option<i64>,
  /// 安装命令是整条字符串，例如 `dsh plugin --profile web add github:o/r`
  #[serde(default)]
  install: Option<String>,
}

#[derive(Deserialize)]
struct RawIndex {
  #[serde(default)]
  updated: String,
  #[serde(default)]
  categories: std::collections::HashMap<String, RawDesc>,
  #[serde(default)]
  plugins: Vec<RawItem>,
}

struct Cache {
  updated: String,
  categories: Vec<MarketCategory>,
  items: Vec<MarketItem>,
}

static CACHE: Mutex<Option<(SystemTime, Cache)>> = Mutex::new(None);

fn app_data_dir() -> PathBuf {
  let home = std::env::var("HOME").unwrap_or_else(|_| "/tmp".to_string());
  PathBuf::from(home)
    .join("Library")
    .join("Application Support")
    .join("com.ldjx.accountmanager")
}

fn cache_path() -> PathBuf {
  app_data_dir().join(CACHE_FILE)
}

fn pick_desc(d: &Option<RawDesc>) -> String {
  let Some(d) = d else { return String::new() };
  if !d.zh.trim().is_empty() {
    return d.zh.trim().to_string();
  }
  d.en.trim().to_string()
}

fn build_cache(raw: RawIndex) -> Cache {
  let mut counts: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
  let mut items: Vec<MarketItem> = Vec::with_capacity(raw.plugins.len());
  for it in raw.plugins {
    if it.name.trim().is_empty() {
      continue;
    }
    *counts.entry(it.category.clone()).or_insert(0) += 1;
    let npm = it.npm.unwrap_or_default().trim().to_string();
    let install = match it.install.as_deref().map(str::trim) {
      Some(v) if !v.is_empty() => v.to_string(),
      _ => npm.clone(),
    };
    items.push(MarketItem {
      name: it.name.trim().to_string(),
      owner: it.owner,
      url: it.url,
      page: it.page,
      category: it.category,
      description: pick_desc(&it.description),
      npm,
      version: it.version.unwrap_or_default(),
      stars: it.stars.unwrap_or(0),
      downloads: it.downloads.unwrap_or(0),
      install,
    });
  }
  // 默认按热度排序，前端可再改
  items.sort_by(|a, b| b.stars.cmp(&a.stars).then(b.downloads.cmp(&a.downloads)));

  let mut categories: Vec<MarketCategory> = raw
    .categories
    .iter()
    .map(|(id, d)| MarketCategory {
      id: id.clone(),
      label: if d.zh.trim().is_empty() { d.en.clone() } else { d.zh.clone() },
      count: *counts.get(id).unwrap_or(&0),
    })
    .collect();
  categories.sort_by(|a, b| b.count.cmp(&a.count));

  Cache {
    updated: raw.updated,
    categories,
    items,
  }
}

/// 读取并缓存索引；文件 mtime 变了就重新解析。
fn load_cache() -> Result<std::sync::MutexGuard<'static, Option<(SystemTime, Cache)>>, String> {
  let mut guard = CACHE.lock().map_err(|_| "市场缓存锁被污染".to_string())?;
  let path = cache_path();
  let meta = std::fs::metadata(&path).map_err(|_| "尚未下载插件市场索引".to_string())?;
  let mtime = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
  let stale = match guard.as_ref() {
    Some((cached_at, _)) => *cached_at != mtime,
    None => true,
  };
  if stale {
    let bytes = std::fs::read(&path).map_err(|e| format!("读取市场缓存失败: {e}"))?;
    let raw: RawIndex = serde_json::from_slice(&bytes).map_err(|e| format!("解析市场索引失败: {e}"))?;
    *guard = Some((mtime, build_cache(raw)));
  }
  Ok(guard)
}

// ---------- 命令 ----------

/// 市场状态：是否已缓存、总条数、数据源更新时间。
#[tauri::command]
pub fn plugin_market_status() -> MarketStatus {
  let path = cache_path();
  let Ok(meta) = std::fs::metadata(&path) else {
    return MarketStatus::default();
  };
  let fetched_at_ms = meta
    .modified()
    .ok()
    .and_then(|t| t.duration_since(SystemTime::UNIX_EPOCH).ok())
    .map(|d| d.as_millis() as u64)
    .unwrap_or(0);
  let mut total = 0;
  let mut updated = String::new();
  if let Ok(guard) = load_cache() {
    if let Some((_, cache)) = guard.as_ref() {
      total = cache.items.len();
      updated = cache.updated.clone();
    }
  }
  MarketStatus {
    cached: true,
    total,
    updated,
    bytes: meta.len(),
    fetched_at_ms,
  }
}

/// 下载最新索引。返回下载后的状态。
#[tauri::command]
pub async fn plugin_market_refresh() -> Result<MarketStatus, String> {
  let client = reqwest::Client::builder()
    .timeout(Duration::from_secs(120))
    .build()
    .map_err(|e| format!("初始化下载客户端失败: {e}"))?;
  let resp = client
    .get(MARKET_URL)
    .header("user-agent", "user-app-plugin-market/1.0")
    .send()
    .await
    .map_err(|e| format!("下载市场索引失败: {e}"))?;
  if !resp.status().is_success() {
    return Err(format!("市场索引返回 HTTP {}", resp.status()));
  }
  let body = resp
    .bytes()
    .await
    .map_err(|e| format!("读取市场响应失败: {e}"))?
    .to_vec();

  // 先落盘到临时文件再改名，避免半截文件被当成有效缓存。
  let dir = app_data_dir();
  std::fs::create_dir_all(&dir).map_err(|e| format!("创建数据目录失败: {e}"))?;
  let tmp = dir.join(format!("{CACHE_FILE}.tmp"));
  std::fs::write(&tmp, &body).map_err(|e| format!("写入市场缓存失败: {e}"))?;
  std::fs::rename(&tmp, cache_path()).map_err(|e| format!("替换市场缓存失败: {e}"))?;
  // 让下次查询重新解析
  if let Ok(mut guard) = CACHE.lock() {
    *guard = None;
  }
  Ok(plugin_market_status())
}

/// 检索市场。
#[tauri::command]
pub fn plugin_market_query(
  query: String,
  category: String,
  sort: String,
  offset: usize,
  limit: usize,
) -> Result<MarketPage, String> {
  let guard = load_cache()?;
  let Some((_, cache)) = guard.as_ref() else {
    return Err("市场索引为空".to_string());
  };
  let q = query.trim().to_lowercase();
  let cat = category.trim().to_lowercase();
  let filtered: Vec<&MarketItem> = cache
    .items
    .iter()
    .filter(|it| {
      if !cat.is_empty() && cat != "all" && it.category.to_lowercase() != cat {
        return false;
      }
      if q.is_empty() {
        return true;
      }
      it.name.to_lowercase().contains(&q)
        || it.owner.to_lowercase().contains(&q)
        || it.description.to_lowercase().contains(&q)
        || it.npm.to_lowercase().contains(&q)
    })
    .collect();

  let sorted: Vec<&MarketItem> = match sort.as_str() {
    "stars" => {
      let mut v = filtered;
      v.sort_by(|a, b| b.stars.cmp(&a.stars));
      v
    }
    "downloads" => {
      let mut v = filtered;
      v.sort_by(|a, b| b.downloads.cmp(&a.downloads));
      v
    }
    "name" => {
      let mut v = filtered;
      v.sort_by(|a, b| a.name.cmp(&b.name));
      v
    }
    _ => filtered, // 默认已是热度序
  };

  let total_matched = sorted.len();
  let take = limit.clamp(1, MAX_LIMIT);
  let items = sorted
    .into_iter()
    .skip(offset)
    .take(take)
    .cloned()
    .collect::<Vec<MarketItem>>();

  Ok(MarketPage {
    total_matched,
    offset,
    items,
  })
}

/// 分类列表（含条目数）。
#[tauri::command]
pub fn plugin_market_categories() -> Result<Vec<MarketCategory>, String> {
  let guard = load_cache()?;
  let Some((_, cache)) = guard.as_ref() else {
    return Err("市场索引为空".to_string());
  };
  Ok(cache.categories.clone())
}

/// 缓存文件是否存在（供前端判断要不要提示下载）。
pub fn market_cache_exists() -> bool {
  Path::new(&cache_path()).is_file()
}

#[cfg(test)]
mod tests {
  use super::*;

  /// 真实索引里 stars/downloads/npm/version 可能是 null，install 是整条字符串。
  /// 这条用一段接近真实结构的最小 JSON 锁住解析契约。
  #[test]
  fn parses_realistic_index_with_nulls_and_string_install() {
    let json = r#"{
      "updated": "2026-12-11",
      "categories": {"ui": {"zh": "UI 增强", "en": "UI"}},
      "plugins": [
        {"name":"a","owner":"o","url":"u","page":"p","category":"ui",
         "description":{"zh":"甲","en":"A"},
         "npm":null,"version":null,"stars":null,"downloads":null,
         "install":"dsh plugin --profile web add github:o/a"},
        {"name":"b","owner":"o","url":"u","page":"p","category":"ui",
         "description":{"zh":"乙","en":"B"},
         "npm":"pkg-b","version":"1.2.3","stars":7,"downloads":3,
         "install":""}
      ]
    }"#;
    let raw: RawIndex = serde_json::from_str(json).expect("真实结构必须能解析");
    let cache = build_cache(raw);
    assert_eq!(cache.items.len(), 2);
    let a = cache.items.iter().find(|i| i.name == "a").expect("a 应存在");
    assert_eq!(a.stars, 0, "null stars 归一为 0");
    assert_eq!(a.downloads, 0, "null downloads 归一为 0");
    assert!(a.install.starts_with("dsh plugin"), "install 原样保留");
    let b = cache.items.iter().find(|i| i.name == "b").expect("b 应存在");
    assert_eq!(b.stars, 7);
    assert_eq!(b.install, "pkg-b", "install 为空时回退 npm");
  }

  fn desc(zh: &str, en: &str) -> Option<RawDesc> {
    Some(RawDesc {
      zh: zh.to_string(),
      en: en.to_string(),
    })
  }

  #[test]
  fn pick_desc_prefers_chinese_then_english() {
    assert_eq!(pick_desc(&desc("中文描述", "english")), "中文描述");
    assert_eq!(pick_desc(&desc("   ", "english")), "english");
    assert_eq!(pick_desc(&None), "");
  }

  #[test]
  fn build_cache_sorts_by_stars_and_counts_categories() {
    let raw = RawIndex {
      updated: "2026-12-11".to_string(),
      categories: [(
        "ui".to_string(),
        RawDesc { zh: "UI 增强".into(), en: "UI".into() },
      )]
      .into_iter()
      .collect(),
      plugins: vec![
        RawItem {
          name: "low".into(),
          owner: "a".into(),
          url: String::new(),
          page: String::new(),
          category: "ui".into(),
          description: desc("低", ""),
          npm: Some("low".into()),
          version: Some("1.0.0".into()),
          stars: Some(1),
          downloads: None,
          install: None,
        },
        RawItem {
          name: "high".into(),
          owner: "b".into(),
          url: String::new(),
          page: String::new(),
          category: "ui".into(),
          description: desc("高", ""),
          npm: Some("high".into()),
          version: Some("2.0.0".into()),
          stars: Some(99),
          downloads: Some(5),
          install: None,
        },
        RawItem {
          name: "".into(), // 空名应被丢弃
          owner: "c".into(),
          url: String::new(),
          page: String::new(),
          category: "ui".into(),
          description: None,
          npm: None,
          version: None,
          stars: None,
          downloads: None,
          install: None,
        },
      ],
    };
    let cache = build_cache(raw);
    assert_eq!(cache.items.len(), 2, "空名条目应被过滤");
    assert_eq!(cache.items[0].name, "high", "应按 stars 降序");
    assert_eq!(cache.categories[0].count, 2);
    assert_eq!(cache.categories[0].label, "UI 增强");
  }

  #[test]
  fn install_falls_back_to_npm_then_name() {
    let raw = RawIndex {
      updated: String::new(),
      categories: Default::default(),
      plugins: vec![RawItem {
        name: "pkg-a".into(),
        owner: "o".into(),
        url: String::new(),
        page: String::new(),
        category: "ui".into(),
        description: None,
        npm: Some("npm-a".into()),
        version: Some("1".into()),
        stars: None,
        downloads: None,
        install: None,
      }],
    };
    let cache = build_cache(raw);
    assert_eq!(cache.items[0].install, "npm-a", "无 install 时回退 npm");
  }
}
