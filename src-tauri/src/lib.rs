use tauri::{TitleBarStyle, WebviewUrl, WebviewWindowBuilder};

pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            // One window per document from phase 1 on; phase 0 opens one empty window.
            WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
                .title("Writer")
                .inner_size(900.0, 760.0)
                .min_inner_size(420.0, 320.0)
                .title_bar_style(TitleBarStyle::Overlay)
                .hidden_title(true)
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Writer");
}
