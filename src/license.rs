use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};

const DEFAULT_LICENSE_URL: &str = "https://your-vercel-app.vercel.app/api/validate";

#[derive(Debug, Serialize)]
struct ValidateRequest {
    key: String,
    device_id: String,
    action: String, // "validate" | "generate"
    #[serde(skip_serializing_if = "Option::is_none")]
    prompt: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ValidateResponse {
    pub valid: bool,
    #[serde(default)]
    pub error: Option<String>,
    #[serde(default)]
    pub name: Option<String>,
    /// Present only on generate action
    #[serde(default)]
    pub response: Option<String>,
}

pub struct LicenseClient {
    base_url: String,
    http: reqwest::Client,
}

impl LicenseClient {
    pub fn new(base_url: Option<String>) -> Self {
        Self {
            base_url: base_url.unwrap_or_else(|| DEFAULT_LICENSE_URL.to_string()),
            http: reqwest::Client::builder()
                .timeout(std::time::Duration::from_secs(20))
                .build()
                .expect("Failed to create HTTP client"),
        }
    }

    /// Simple key validation
    pub async fn validate(&self, key: &str, device_id: &str) -> Result<ValidateResponse> {
        let body = ValidateRequest {
            key: key.to_string(),
            device_id: device_id.to_string(),
            action: "validate".to_string(),
            prompt: None,
        };

        self.post(&body).await
    }

    /// Validate + generate OpenAI response in one call (key never leaves your Vercel)
    pub async fn generate(
        &self,
        key: &str,
        device_id: &str,
        prompt: &str,
    ) -> Result<String> {
        let body = ValidateRequest {
            key: key.to_string(),
            device_id: device_id.to_string(),
            action: "generate".to_string(),
            prompt: Some(prompt.to_string()),
        };

        let resp = self.post(&body).await?;

        if !resp.valid {
            bail!(resp.error.unwrap_or_else(|| "Clé invalide".into()));
        }

        resp.response
            .context("Réponse OpenAI vide")
    }

    async fn post(&self, body: &ValidateRequest) -> Result<ValidateResponse> {
        let res = self
            .http
            .post(&self.base_url)
            .json(body)
            .send()
            .await
            .context("Serveur de licence injoignable")?;

        let status = res.status();
        let data: ValidateResponse = res
            .json()
            .await
            .context("Réponse licence illisible")?;

        if !status.is_success() && !data.valid {
            bail!(data.error.unwrap_or_else(|| format!("HTTP {}", status)));
        }

        Ok(data)
    }
}
