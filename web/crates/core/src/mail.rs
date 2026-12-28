//! Plain-text mail over the `SMTP_URL` relay. Only two-step login codes use it, a few a day, so each message
//! opens its own connection.
use lettre::message::Mailbox;
use lettre::message::header::ContentType;
use lettre::{AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor};

use crate::config::Smtp;
use crate::{CoreError, CoreResult};

/// Sends a plain-text message. Failures are logged and reported without relay details.
pub async fn send(smtp: &Smtp, to: &str, subject: &str, body: String) -> CoreResult<()> {
    let unavailable = || CoreError::Unavailable("The email could not be sent. Try again later.".into());
    let from: Mailbox = smtp.from.parse().map_err(|e| {
        tracing::error!("SMTP_FROM is not a valid address: {e}");
        unavailable()
    })?;
    let to: Mailbox = to.parse().map_err(|_| CoreError::field("email", "Your account's email address is invalid."))?;
    let message = Message::builder()
        .from(from)
        .to(to)
        .subject(subject)
        .header(ContentType::TEXT_PLAIN)
        .body(body)
        .map_err(|e| CoreError::Other(e.into()))?;
    // lettre's errors don't echo the URL, but say only what failed, not how the relay was reached
    let transport = AsyncSmtpTransport::<Tokio1Executor>::from_url(&smtp.url)
        .map_err(|_| {
            tracing::error!("SMTP_URL could not be used");
            unavailable()
        })?
        .build();
    transport.send(message).await.map_err(|e| {
        tracing::warn!("sending mail failed: {e}");
        unavailable()
    })?;
    Ok(())
}
