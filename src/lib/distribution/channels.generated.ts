// GENERATED FILE - do not edit. Run: bun run channels:showcase
//
// Source: distribution/channels.yaml (live channels only), via
// scripts/generate-channel-showcase.mjs. CI fails on drift
// (bun run channels:showcase:check), so this file is always the inventory.

/** The row of the login hero's deploy block a channel belongs to. */
export type ShowcaseGroup = "containers" | "kubernetes" | "paas" | "packages";

/** Platforms a live channel serves, in the canonical order of distribution/channels.yaml. */
export type ShowcasePlatform = "linux" | "macos" | "windows" | "container" | "kubernetes" | "cloud";

export interface ShowcaseChannel {
  id: string;
  label: string;
  group: ShowcaseGroup;
}

export const LIVE_CHANNELS: readonly ShowcaseChannel[] = [
  { id: "github-release", label: "GitHub Releases", group: "packages" },
  { id: "docker-ghcr", label: "Docker image (GHCR)", group: "containers" },
  { id: "docker-hub-mirror", label: "Docker Hub mirror", group: "containers" },
  { id: "trueforge-containerforge", label: "TrueForge ContainerForge", group: "containers" },
  { id: "npm", label: "npm @libredb/studio", group: "packages" },
  { id: "helm", label: "Helm chart", group: "kubernetes" },
  { id: "homebrew", label: "Homebrew tap", group: "packages" },
  { id: "snap", label: "Snap Store", group: "packages" },
  { id: "linux-deb-rpm", label: "Linux .deb / .rpm", group: "packages" },
  { id: "appimage", label: "Desktop app (AppImage, .deb)", group: "packages" },
  { id: "vscode-marketplace", label: "VS Code extension", group: "packages" },
  { id: "railway-template", label: "Railway one-click template", group: "paas" },
  { id: "koyeb-deploy-button", label: "Koyeb deploy button", group: "paas" },
  { id: "fly-io", label: "Fly.io launch config", group: "paas" },
  { id: "render", label: "Render Blueprint", group: "paas" },
  { id: "unraid-ca", label: "Unraid Community Apps", group: "paas" },
  { id: "dokku-plugin", label: "Dokku plugin", group: "paas" },
  { id: "ddev-addon", label: "DDEV add-on", group: "paas" },
  { id: "devcontainer-feature", label: "Dev Container Feature", group: "paas" },
  { id: "home-assistant", label: "Home Assistant", group: "paas" },
  { id: "runtipi-store", label: "Runtipi store", group: "paas" },
  { id: "umbrel-community-store", label: "Umbrel community store", group: "paas" },
  { id: "caprover-official", label: "CapRover official", group: "paas" },
  { id: "caprover-autoconnect", label: "CapRover auto-connect", group: "paas" },
  { id: "dokploy", label: "Dokploy template catalog", group: "paas" },
  { id: "pethost", label: "Pethost", group: "paas" },
  { id: "cosmos", label: "Cosmos servapp marketplace", group: "paas" },
  { id: "kubero", label: "Kubero template catalog", group: "paas" },
  { id: "sealos", label: "Sealos App Store template", group: "paas" },
  { id: "truenas-scale", label: "TrueNAS SCALE apps", group: "paas" },
  { id: "casaos", label: "CasaOS App Store", group: "paas" },
  { id: "okxlin-appstore", label: "1Panel community store", group: "paas" },
  { id: "arcane", label: "Arcane templates", group: "paas" },
  { id: "servera", label: "Servera templates", group: "paas" },
  { id: "umbrel", label: "Umbrel App Store", group: "paas" },
  { id: "easypanel", label: "Easypanel template catalog", group: "paas" },
  { id: "portainer-templates-as93", label: "Portainer templates (as93)", group: "paas" },
  { id: "operatorhub-community", label: "OperatorHub / OpenShift", group: "kubernetes" },
  { id: "zopdev-helm-charts", label: "ZopDev Helm Charts", group: "kubernetes" },
  { id: "truecharts", label: "TrueCharts", group: "kubernetes" },
  { id: "proxmox-community-scripts", label: "Proxmox VE and Incus Helper-Scripts", group: "paas" },
  { id: "proxmenux", label: "ProxMenux", group: "paas" },
  { id: "yunohost", label: "YunoHost", group: "paas" },
  { id: "rancher-partner", label: "Rancher Partner Charts", group: "kubernetes" },
  { id: "railyard", label: "Railyard template catalog", group: "paas" },
  { id: "weeny-cloud", label: "Weeny Cloud", group: "paas" },
  { id: "hostim", label: "Hostim", group: "paas" },
  { id: "levelrail", label: "Levelrail", group: "paas" },
  { id: "litepod", label: "LitePod", group: "paas" },
  { id: "cloudgate", label: "Cloudgate", group: "paas" },
  { id: "icestore", label: "IceStore (ZimaOS, CasaOS)", group: "paas" },
  { id: "homelabarr", label: "HomelabARR", group: "paas" },
  { id: "noust", label: "Noust", group: "paas" },
  { id: "nibrun", label: "nibrun", group: "paas" },
  { id: "xcloud", label: "xCloud", group: "paas" },
  { id: "nodion", label: "Nodion", group: "paas" },
  { id: "dawlify", label: "Dawlify", group: "paas" },
  { id: "zenith-hosting", label: "Zenith Hosting", group: "paas" },
  { id: "fygoos", label: "FygoOS", group: "paas" },
  { id: "digitalocean", label: "DigitalOcean Marketplace", group: "paas" },
  { id: "gcp-marketplace", label: "Google Cloud Marketplace", group: "paas" },
  { id: "azure-marketplace", label: "Azure Marketplace", group: "paas" },
  { id: "aws-marketplace", label: "AWS Marketplace", group: "paas" },
  { id: "winget", label: "winget", group: "packages" },
  { id: "chocolatey", label: "Chocolatey", group: "packages" },
  { id: "scoop", label: "Scoop", group: "packages" },
  { id: "flatpark", label: "FlatPark (Flatpak)", group: "packages" },
  { id: "omapak", label: "Omapak (Flatpak)", group: "packages" },
  { id: "appimagehub", label: "AppImageHub", group: "packages" },
];

export const LIVE_PLATFORMS: readonly ShowcasePlatform[] = [
  "linux",
  "macos",
  "windows",
  "container",
  "kubernetes",
  "cloud",
];
