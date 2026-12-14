# frozen_string_literal: true

# Homebrew cask for Proread, published in the proread/homebrew-tap repository
# (Casks/proread.rb). Install: brew install --cask proread/tap/proread
#
# Proread isn't notarized by Apple yet, so after installing, this cask removes
# macOS's quarantine flag from Proread.app. That is what lets it open without
# the Gatekeeper warning; installing from this tap means trusting it in place
# of Apple's notarization. Downloads of the .dmg from GitHub keep the warning.
#
# On a new release, update `version` and `sha256`
# (shasum -a 256 Proread-VERSION-arm64.dmg).
cask "proread" do
  version "0.2.0-alpha.50"
  sha256 "c4d125574bede02228146f328580e9c7ee4296f5b2f8ec79776cfb2c3f79d1d1"

  url "https://github.com/proread/reader/releases/download/v#{version}/Proread-#{version}-arm64.dmg",
      verified: "github.com/proread/reader/"
  name "Proread"
  desc "Local-first reader where your terminal agent answers questions about books"
  homepage "https://proread.ai/"

  livecheck do
    url :url
    strategy :github_releases
  end

  depends_on arch: :arm64
  depends_on macos: ">= :monterey"

  app "Proread.app"

  postflight_steps do
    run "/usr/bin/xattr",
        args:           ["-dr", "com.apple.quarantine", "{{appdir}}/Proread.app"],
        writable_paths: ["Proread.app"],
        writable_base:  :appdir,
        must_succeed:   false
  end

  zap trash: [
    "~/Library/Application Support/Proread",
    "~/Library/Logs/Proread",
    "~/Library/Preferences/com.proread.app.plist",
    "~/Library/Saved Application State/com.proread.app.savedState",
  ]

  caveats <<~EOS
    Proread is not notarized by Apple yet. This cask removed macOS's
    quarantine flag from Proread.app so it opens without a warning.
  EOS
end
