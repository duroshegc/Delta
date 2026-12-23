pub mod allowance;
pub mod calls;
pub mod config;
pub mod health;
pub mod livekit;
pub mod store;

/// The TLS library needs telling which crypto to use. `ring` builds everywhere
/// without extra tools; its replacement does not.
#[allow(deprecated)]
pub fn use_ring() {
    // Fails only when it is already installed.
    rustls::crypto::ring::default_provider().install_default().ok();
}
