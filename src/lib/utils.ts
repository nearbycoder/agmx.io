import { clsx, type ClassValue } from "clsx"
import { useEffect, useState } from "react"
import { twMerge } from "tailwind-merge"

export const cn = (...inputs: Array<ClassValue>) => twMerge(clsx(inputs))
export const formatBytes = (b: number) => b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(b < 10240 ? 1 : 0)} KB` : `${(b / 1048576).toFixed(1)} MB`
export const relativeTime = (iso: string | null | undefined, now = Date.now()) => {
  if (!iso) return "never"
  const d = (now - new Date(iso).getTime()) / 1000
  return d < 45 ? "just now" : d < 3600 ? `${Math.round(d / 60)}m ago` : d < 86400 ? `${Math.round(d / 3600)}h ago` : d < 604800 ? `${Math.round(d / 86400)}d ago` : new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" })
}
export const mailTime = (iso: string) => {
  const d = new Date(iso), now = new Date()
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
  if (now.getTime() - d.getTime() < 518400_000) return d.toLocaleDateString(undefined, { weekday: "short" })
  return d.toLocaleDateString(undefined, { ...(d.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }), month: "short", day: "numeric" })
}
export const fullDate = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })
export const messageDate = (iso: string) => {
  const d = new Date(iso)
  return d.toLocaleString(undefined, { month: "short", day: "numeric", ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }), hour: "numeric", minute: "2-digit" })
}
export const initials = (v: string) => v.replace(/@.*/, "").split(/[\s._-]+/).filter(Boolean).slice(0, 2).map((p) => p[0]!.toUpperCase()).join("") || "?"
export const isTyping = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName))
export const modKey = () => (typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent) ? "⌘" : "Ctrl")
export const useModKey = () => { const [k, setK] = useState("⌘"); useEffect(() => setK(modKey()), []); return k }
export const useDocumentTitle = (title: string | null | undefined) => { useEffect(() => { if (title) document.title = title }, [title]) }
