// language: Rust, file: src/browser_cookies.rs
// 从本机已安装的 Chromium 系浏览器（Chrome / Edge / Brave / Chromium）直接提取 Cookie，
// 转换成 `platform::parse_imported_cookies` 认可的 Netscape 格式，
// 交给现有的 `write_imported_cookies_to_store` 注入隔离容器，免去二次登录。
//
// 设计约束：
// 1. 只读。查询用 `mode=ro` 打开 Cookies 库；浏览器正在运行导致库被占用时先复制到临时目录再读，
//    绝不写入原库。
// 2. 解密留在本机。Windows 走 DPAPI（CryptUnprotectData），macOS 走 Keychain
//    （Chrome Safe Storage），明文只在本进程内存里存在，落盘前已被转成待注入的 spec 列表。
// 3. 默认关闭。是否使用由调用方显式传参决定，避免「静默读用户浏览器」。
// 4. 域名白名单。只取目标站点主域及其父域，绝不整库搬运。

use std::path::{Path, PathBuf};

/// 一个可被提取的浏览器安装。
#[derive(Debug, Clone)]
pub struct BrowserProfile {
  /// 展示名，例如 "Chrome" / "Edge"
  pub browser: String,
  /// 配置目录展示名，例如 "Default" / "Profile 1"
  pub profile: String,
  /// Cookies 数据库绝对路径
  pub cookies_db: PathBuf,
  /// 同目录下的 Local State（存放加密密钥）
  pub local_state: Option<PathBuf>,
}

/// 提取到的单条 Cookie。
#[derive(Debug, Clone)]
pub struct ExtractedCookie {
  pub domain: String,
  pub name: String,
  pub value: String,
  pub path: String,
  pub expires_utc: i64,
  pub secure: bool,
}

fn home_dir() -> Option<PathBuf> {
  #[cfg(windows)]
  {
    std::env::var_os("USERPROFILE").map(PathBuf::from)
  }
  #[cfg(not(windows))]
  {
    std::env::var_os("HOME").map(PathBuf::from)
  }
}

/// 枚举本机所有可读的 Chromium 系浏览器配置。
pub fn discover_profiles() -> Vec<BrowserProfile> {
  let mut out = Vec::new();
  #[cfg(windows)]
  {
    let Some(home) = home_dir() else {
      return out;
    };
    let local = home.join("AppData").join("Local");
    // (展示名, Local 下的相对根目录)
    let candidates: &[(&str, &str)] = &[
      ("Chrome", r"Google\Chrome\User Data"),
      ("Edge", r"Microsoft\Edge\User Data"),
      ("Brave", r"BraveSoftware\Brave-Browser\User Data"),
      ("Chromium", r"Chromium\User Data"),
    ];
    for (name, rel) in candidates {
      let root = local.join(rel);
      if !root.is_dir() {
        continue;
      }
      let local_state = root.join("Local State");
      for profile_dir in list_profile_dirs(&root) {
        let db = profile_dir.join("Network").join("Cookies");
        // 老版本 Chrome 把 Cookies 直接放在 profile 根下
        let db = if db.is_file() {
          db
        } else {
          let legacy = profile_dir.join("Cookies");
          if legacy.is_file() {
            legacy
          } else {
            continue;
          }
        };
        let profile = profile_dir
          .file_name()
          .map(|s| s.to_string_lossy().to_string())
          .unwrap_or_else(|| "Default".to_string());
        out.push(BrowserProfile {
          browser: (*name).to_string(),
          profile,
          cookies_db: db,
          local_state: if local_state.is_file() {
            Some(local_state.clone())
          } else {
            None
          },
        });
      }
    }
  }
  #[cfg(target_os = "macos")]
  {
    let Some(home) = home_dir() else {
      return out;
    };
    let support = home.join("Library").join("Application Support");
    let candidates: &[(&str, &str)] = &[
      ("Chrome", "Google/Chrome"),
      ("Edge", "Microsoft Edge"),
      ("Brave", "BraveSoftware/Brave-Browser"),
      ("Chromium", "Chromium"),
    ];
    for (name, rel) in candidates {
      let root = support.join(rel);
      if !root.is_dir() {
        continue;
      }
      let local_state = root.join("Local State");
      for profile_dir in list_profile_dirs(&root) {
        let db = profile_dir.join("Network").join("Cookies");
        let db = if db.is_file() {
          db
        } else {
          let legacy = profile_dir.join("Cookies");
          if legacy.is_file() {
            legacy
          } else {
            continue;
          }
        };
        let profile = profile_dir
          .file_name()
          .map(|s| s.to_string_lossy().to_string())
          .unwrap_or_else(|| "Default".to_string());
        out.push(BrowserProfile {
          browser: (*name).to_string(),
          profile,
          cookies_db: db,
          local_state: if local_state.is_file() {
            Some(local_state.clone())
          } else {
            None
          },
        });
      }
    }
  }
  out
}

/// 列出 `User Data` 下的所有 profile 目录（Default / Profile N / Guest Profile 除外）。
fn list_profile_dirs(root: &Path) -> Vec<PathBuf> {
  let mut out = Vec::new();
  let Ok(entries) = std::fs::read_dir(root) else {
    return out;
  };
  for entry in entries.flatten() {
    let path = entry.path();
    if !path.is_dir() {
      continue;
    }
    let name = path
      .file_name()
      .map(|s| s.to_string_lossy().to_string())
      .unwrap_or_default();
    let is_profile = name == "Default"
      || (name.starts_with("Profile ") && name[8..].chars().all(|c| c.is_ascii_digit()));
    if is_profile {
      out.push(path);
    }
  }
  // Default 优先，其次按 Profile 编号排序
  out.sort_by_key(|p| {
    let n = p.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    if n == "Default" {
      0
    } else {
      n[8..].parse::<u32>().unwrap_or(9999)
    }
  });
  out
}

/// 判断 cookie 域名是否命中目标 host（含父域匹配：a.b.com 命中 b.com）。
pub fn domain_matches(cookie_domain: &str, target_host: &str) -> bool {
  let cd = cookie_domain.trim_start_matches('.').to_ascii_lowercase();
  let th = target_host.trim_start_matches('.').to_ascii_lowercase();
  if cd.is_empty() || th.is_empty() {
    return false;
  }
  th == cd || th.ends_with(&format!(".{cd}"))
}

/// 从指定浏览器配置里提取目标 host 的 Cookie。
/// `hosts` 里的每个 host 都会参与匹配；返回去重后的结果。
pub fn extract_cookies(
  profile: &BrowserProfile,
  hosts: &[String],
) -> Result<Vec<ExtractedCookie>, String> {
  if hosts.is_empty() {
    return Err("未提供目标域名".to_string());
  }
  let db_path = stage_readable_db(&profile.cookies_db)?;
  let conn = rusqlite::Connection::open_with_flags(
    &db_path,
    rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
  )
  .map_err(|e| format!("打开 Cookies 库失败: {e}"))?;

  let key = load_encryption_key(profile).ok();
  let mut stmt = conn
    .prepare(
      "SELECT host_key, name, value, encrypted_value, path, expires_utc, is_secure, is_httponly \
       FROM cookies",
    )
    .map_err(|e| format!("查询 cookies 表失败: {e}"))?;

  let rows = stmt
    .query_map([], |row| {
      let host: String = row.get(0)?;
      let name: String = row.get(1)?;
      let plain: String = row.get(2).unwrap_or_default();
      let enc: Vec<u8> = row.get(3).unwrap_or_default();
      let path: String = row.get(4).unwrap_or_default();
      let expires: i64 = row.get(5).unwrap_or(0);
      let secure: i64 = row.get(6).unwrap_or(0);
      let _http_only: i64 = row.get(7).unwrap_or(0);
      Ok((host, name, plain, enc, path, expires, secure))
    })
    .map_err(|e| format!("读取 cookies 行失败: {e}"))?;

  let mut out: Vec<ExtractedCookie> = Vec::new();
  for row in rows.flatten() {
    let (host, name, plain, enc, path, expires, secure) = row;
    if !hosts.iter().any(|h| domain_matches(&host, h)) {
      continue;
    }
    let value = if !plain.is_empty() {
      plain
    } else if enc.is_empty() {
      continue;
    } else {
      match key.as_ref().and_then(|k| decrypt_cookie_value(&enc, k)) {
        Some(v) => v,
        None => continue, // 解不开的条目直接跳过，不写入垃圾数据
      }
    };
    if value.is_empty() {
      continue;
    }
    out.push(ExtractedCookie {
      domain: host,
      name,
      value,
      path: if path.is_empty() { "/".to_string() } else { path },
      expires_utc: expires,
      secure: secure != 0,
    });
  }

  // 清理临时副本
  if db_path != profile.cookies_db {
    let _ = std::fs::remove_file(&db_path);
    let _ = std::fs::remove_file(db_path.with_extension("db-wal"));
    let _ = std::fs::remove_file(db_path.with_extension("db-shm"));
  }
  Ok(out)
}

/// 浏览器运行时会锁库；被占用就复制一份到临时目录读，保证绝不写原库。
fn stage_readable_db(src: &Path) -> Result<PathBuf, String> {
  let dest = std::env::temp_dir().join(format!(
    "maam-cookies-{}.db",
    uuid::Uuid::new_v4().simple()
  ));
  match std::fs::copy(src, &dest) {
    Ok(_) => Ok(dest),
    Err(e) => Err(format!(
      "读取 Cookies 库失败（浏览器占用且无法复制）: {e}\n源: {}",
      src.display()
    )),
  }
}

/// Netscape cookies.txt 格式，交给 `platform::parse_imported_cookies` 统一解析。
pub fn to_netscape(cookies: &[ExtractedCookie]) -> String {
  let mut s = String::from("# Netscape HTTP Cookie File\n");
  for c in cookies {
    let domain = if c.domain.starts_with('.') {
      c.domain.clone()
    } else {
      format!(".{}", c.domain)
    };
    let include_sub = if domain.starts_with('.') { "TRUE" } else { "FALSE" };
    // 0 表示会话 Cookie
    let expires = if c.expires_utc <= 0 { 0 } else { c.expires_utc };
    s.push_str(&format!(
      "{}\t{}\t{}\t{}\t{}\t{}\t{}\n",
      domain,
      include_sub,
      c.path,
      if c.secure { "TRUE" } else { "FALSE" },
      expires,
      c.name,
      c.value
    ));
  }
  s
}

// ---------------- 平台解密 ----------------

#[derive(Debug, Clone)]
pub struct EncryptionKey {
  bytes: Vec<u8>,
}

#[cfg(windows)]
fn load_encryption_key(profile: &BrowserProfile) -> Result<EncryptionKey, String> {
  // Chrome v80+ 的密钥：Local State -> os_crypt.encrypted_key，
  // base64 解码后去掉 5 字节 "DPAPI" 前缀，再做一次 DPAPI 解密。
  let ls = profile
    .local_state
    .as_ref()
    .ok_or_else(|| "未找到 Local State".to_string())?;
  let raw = std::fs::read_to_string(ls).map_err(|e| format!("读取 Local State 失败: {e}"))?;
  let v: serde_json::Value =
    serde_json::from_str(&raw).map_err(|e| format!("解析 Local State 失败: {e}"))?;
  let b64 = v
    .pointer("/os_crypt/encrypted_key")
    .and_then(|x| x.as_str())
    .ok_or_else(|| "Local State 缺少 os_crypt.encrypted_key".to_string())?;
  let decoded = base64::Engine::decode(&base64::engine::general_purpose::STANDARD, b64)
    .map_err(|e| format!("encrypted_key base64 解码失败: {e}"))?;
  if decoded.len() <= 5 || &decoded[..5] != b"DPAPI" {
    return Err("encrypted_key 不是预期的 DPAPI 格式".to_string());
  }
  let cipher = &decoded[5..];
  let plain = dpapi_unprotect(cipher)?;
  Ok(EncryptionKey { bytes: plain })
}

#[cfg(windows)]
fn dpapi_unprotect(data: &[u8]) -> Result<Vec<u8>, String> {
  use windows::Win32::Foundation::LocalFree;
  use windows::Win32::Security::Cryptography::{
    CryptUnprotectData, CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN,
  };
  let mut input = CRYPT_INTEGER_BLOB {
    cbData: data.len() as u32,
    pbData: data.as_ptr() as *mut u8,
  };
  let mut output = CRYPT_INTEGER_BLOB {
    cbData: 0,
    pbData: std::ptr::null_mut(),
  };
  let ok = unsafe {
    CryptUnprotectData(
      &mut input,
      None,
      None,
      None,
      None,
      CRYPTPROTECT_UI_FORBIDDEN,
      &mut output,
    )
  };
  if ok.is_err() {
    return Err("DPAPI 解密失败（可能不是当前用户加密的）".to_string());
  }
  let plain = unsafe {
    std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec()
  };
  unsafe {
    let _ = LocalFree(Some(windows::Win32::Foundation::HLOCAL(output.pbData as *mut _)));
  }
  Ok(plain)
}

#[cfg(target_os = "macos")]
fn load_encryption_key(profile: &BrowserProfile) -> Result<EncryptionKey, String> {
  // macOS 上 Chrome 用 Keychain 里的 "Chrome Safe Storage" 口令 + PBKDF2-SHA1 派生 AES-128-CBC 密钥。
  // 需要用户首次授权访问钥匙串；拿不到就退回"仅明文 Cookie"模式。
  let service = match profile.browser.as_str() {
    "Edge" => "Microsoft Edge Safe Storage",
    "Brave" => "Brave Safe Storage",
    "Chromium" => "Chromium Safe Storage",
    _ => "Chrome Safe Storage",
  };
  let out = std::process::Command::new("security")
    .args(["find-generic-password", "-w", "-s", service])
    .output()
    .map_err(|e| format!("调用 security 失败: {e}"))?;
  if !out.status.success() {
    return Err(format!("钥匙串中未找到 {service}"));
  }
  let password = String::from_utf8_lossy(&out.stdout).trim().to_string();
  if password.is_empty() {
    return Err("钥匙串口令为空".to_string());
  }
  // PBKDF2-HMAC-SHA1，迭代 1003 次，16 字节输出
  let mut key = [0u8; 16];
  pbkdf2::pbkdf2_hmac::<sha1::Sha1>(password.as_bytes(), b"saltysalt", 1003, &mut key);
  Ok(EncryptionKey {
    bytes: key.to_vec(),
  })
}

#[cfg(not(any(windows, target_os = "macos")))]
fn load_encryption_key(_profile: &BrowserProfile) -> Result<EncryptionKey, String> {
  Err("当前平台不支持读取浏览器加密 Cookie".to_string())
}

/// 解密单个 cookie 值。Chrome v80+ 是 v10/v11 + AES-256-GCM：
/// 前缀 3 字节 + 12 字节 nonce + 密文 + 16 字节 tag。
#[cfg(windows)]
fn decrypt_cookie_value(enc: &[u8], key: &EncryptionKey) -> Option<String> {
  if enc.len() < 3 {
    return None;
  }
  let prefix = &enc[..3];
  if prefix == b"v10" || prefix == b"v11" {
    let payload = &enc[3..];
    if payload.len() < 12 + 16 {
      return None;
    }
    let nonce = &payload[..12];
    let ct_and_tag = &payload[12..];
    use aes_gcm::aead::{Aead, KeyInit};
    use aes_gcm::{Aes256Gcm, Nonce};
    let cipher = Aes256Gcm::new_from_slice(&key.bytes).ok()?;
    let nonce = Nonce::from_slice(nonce);
    let plain = cipher.decrypt(nonce, ct_and_tag).ok()?;
    return String::from_utf8(plain).ok();
  }
  // v0 及更早：整个 payload 就是 DPAPI 密文
  let plain = dpapi_unprotect(enc).ok()?;
  String::from_utf8(plain).ok()
}

#[cfg(target_os = "macos")]
fn decrypt_cookie_value(enc: &[u8], key: &EncryptionKey) -> Option<String> {
  if enc.len() < 3 {
    return None;
  }
  let prefix = &enc[..3];
  if prefix == b"v10" || prefix == b"v11" {
    // Chrome macOS 用 16 字节 IV（空格） + AES-128-CBC
    use aes::cipher::{block_padding::Pkcs7, BlockDecryptMut, KeyIvInit};
    type Dec = cbc::Decryptor<aes::Aes128>;
    let iv = [b' '; 16];
    let mut buf = enc[3..].to_vec();
    let dec = Dec::new_from_slices(&key.bytes, &iv).ok()?;
    let out = dec.decrypt_padded_mut::<Pkcs7>(&mut buf).ok()?;
    // 新版会带 32 字节 SHA256(host_key) 前缀，失败时尝试跳过
    if let Ok(s) = std::str::from_utf8(out) {
      return Some(strip_hash_prefix(s));
    }
    return None;
  }
  None
}

/// 新版 Chrome 在明文前塞了 32 字节 domain hash 的十六进制表示，剥掉它。
#[cfg(any(target_os = "macos", test))]
fn strip_hash_prefix(s: &str) -> String {
  let bytes = s.as_bytes();
  if bytes.len() > 32 && bytes[..32].iter().all(|b| b.is_ascii_hexdigit()) {
    s[32..].to_string()
  } else {
    s.to_string()
  }
}

#[cfg(not(any(windows, target_os = "macos")))]
fn decrypt_cookie_value(_enc: &[u8], _key: &EncryptionKey) -> Option<String> {
  None
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn domain_matching_handles_subdomains_and_leading_dot() {
    assert!(domain_matches(".example.com", "example.com"));
    assert!(domain_matches(".example.com", "a.example.com"));
    assert!(domain_matches("a.example.com", "a.example.com"));
    assert!(!domain_matches(".example.com", "notexample.com"));
    assert!(!domain_matches(".example.com", "example.com.evil.com"));
    assert!(!domain_matches("", "example.com"));
  }

  #[test]
  fn netscape_serialization_keeps_leading_dot_and_flags() {
    let cookies = vec![ExtractedCookie {
      domain: ".example.com".to_string(),
      name: "sid".to_string(),
      value: "abc".to_string(),
      path: "/".to_string(),
      expires_utc: 1700000000,
      secure: true,
    }];
    let text = to_netscape(&cookies);
    let line = text.lines().nth(1).unwrap();
    assert!(line.starts_with(".example.com\tTRUE\t/"));
    assert!(line.contains("\tTRUE\t1700000000\tsid\tabc"));
  }

  #[test]
  fn netscape_marks_session_cookie_with_zero_expiry() {
    let cookies = vec![ExtractedCookie {
      domain: "example.com".to_string(),
      name: "s".to_string(),
      value: "v".to_string(),
      path: "/".to_string(),
      expires_utc: 0,
      secure: false,
    }];
    let text = to_netscape(&cookies);
    let line = text.lines().nth(1).unwrap();
    assert_eq!(line, ".example.com\tTRUE\t/\tFALSE\t0\ts\tv");
  }

  #[test]
  fn strip_hash_prefix_removes_32_hex_chars() {
    let s = "0123456789abcdef0123456789abcdefrealvalue";
    assert_eq!(strip_hash_prefix(s), "realvalue");
    assert_eq!(strip_hash_prefix("novaluehere"), "novaluehere");
  }
}
