// Line icons from the AwaazSetu design. <IconSprite/> is rendered once; <Icon name="mic"/> uses it.

export function IconSprite() {
  return (
    <svg width="0" height="0" style={{ position: 'absolute' }} aria-hidden="true">
      <symbol id="i-logo" viewBox="0 0 24 24"><path d="M3 18c3-6 15-6 18 0" /><path d="M7 18v3M12 15.5V21M17 18v3" /><path d="M9 8.5a4 4 0 016 0" /><path d="M6.5 6a7.5 7.5 0 0111 0" /></symbol>
      <symbol id="i-mic" viewBox="0 0 24 24"><rect x="9" y="2.5" width="6" height="12" rx="3" /><path d="M5 11a7 7 0 0014 0M12 18v3.5M8.5 21.5h7" /></symbol>
      <symbol id="i-speak" viewBox="0 0 24 24"><path d="M4 10v4h4l5 4V6L8 10H4z" /><path d="M16 9a4 4 0 010 6M18.5 6.5a8 8 0 010 11" /></symbol>
      <symbol id="i-again" viewBox="0 0 24 24"><path d="M4 12a8 8 0 102.3-5.6" /><path d="M4 4v4.5h4.5" /></symbol>
      <symbol id="i-back" viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7" /></symbol>
      <symbol id="i-check" viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7" /></symbol>
      <symbol id="i-x" viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18" /></symbol>
      <symbol id="i-pin" viewBox="0 0 24 24"><path d="M12 21s7-6.2 7-12a7 7 0 10-14 0c0 5.8 7 12 7 12z" /><circle cx="12" cy="9" r="2.5" /></symbol>
      <symbol id="i-bell" viewBox="0 0 24 24"><path d="M6 16V11a6 6 0 0112 0v5l1.5 2h-15z" /><path d="M10 20.5a2 2 0 004 0" /></symbol>
      <symbol id="i-clock" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3.5 2" /></symbol>
      <symbol id="i-share" viewBox="0 0 24 24"><circle cx="18" cy="5.5" r="2.5" /><circle cx="6" cy="12" r="2.5" /><circle cx="18" cy="18.5" r="2.5" /><path d="M8.2 10.8l7.6-4M8.2 13.2l7.6 4" /></symbol>
      <symbol id="i-ext" viewBox="0 0 24 24"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 01-1 1H5a1 1 0 01-1-1V7a1 1 0 011-1h5" /></symbol>
      <symbol id="i-camera" viewBox="0 0 24 24"><path d="M4 8h3l2-2.5h6L17 8h3a1 1 0 011 1v9a1 1 0 01-1 1H4a1 1 0 01-1-1V9a1 1 0 011-1z" /><circle cx="12" cy="13" r="3.5" /></symbol>
      <symbol id="i-letter" viewBox="0 0 24 24"><path d="M6 3h8l4 4v14H6z" /><path d="M14 3v4h4M9 12h6M9 15.5h6M9 9h3" /></symbol>
      <symbol id="i-up" viewBox="0 0 24 24"><path d="M12 19V5M6 11l6-6 6 6" /></symbol>
      <symbol id="i-people" viewBox="0 0 24 24"><circle cx="9" cy="8" r="3" /><path d="M3.5 19a5.5 5.5 0 0111 0" /><circle cx="17" cy="9" r="2.5" /><path d="M15.5 14.2A4.5 4.5 0 0121 19" /></symbol>
      <symbol id="i-wifi" viewBox="0 0 24 24"><path d="M5 12.5a10 10 0 0114 0M8.5 16a5 5 0 017 0" /><circle cx="12" cy="19.2" r="1" /></symbol>
      <symbol id="c-garbage" viewBox="0 0 24 24"><path d="M4 7h16" /><path d="M9.5 7V4.5h5V7" /><path d="M6 7l1.2 13h9.6L18 7" /><path d="M10 11v5.5M14 11v5.5" /></symbol>
      <symbol id="c-light" viewBox="0 0 24 24"><path d="M7 21V7a4 4 0 014-4h4" /><path d="M12.5 6h6l-1.2 3.2h-3.6z" /><path d="M13.5 12l-.8 1.6M17.5 12l.8 1.6M15.5 12.2v1.8" /><path d="M4.5 21h5" /></symbol>
      <symbol id="c-water" viewBox="0 0 24 24"><path d="M3 5v6M3 8h9a3 3 0 013 3v1.5" /><path d="M8 8V5.5M6 5.5h4" /><path d="M15 15.5c1 1.3 1.7 2.3 1.7 3.2a1.7 1.7 0 01-3.4 0c0-.9.7-1.9 1.7-3.2z" /></symbol>
      <symbol id="c-road" viewBox="0 0 24 24"><path d="M8.5 3L4 21M15.5 3L20 21" /><path d="M12 4v2.2M12 9v2.2" /><path d="M8.6 17.2c0-1 1.5-1.8 3.4-1.8s3.4.8 3.4 1.8-1.5 1.8-3.4 1.8-3.4-.8-3.4-1.8z" /></symbol>
      <symbol id="c-drain" viewBox="0 0 24 24"><rect x="4" y="10" width="16" height="10" rx="2" /><path d="M8 10v10M12 10v10M16 10v10" /><path d="M4 5.5c1.3 1 2.7 1 4 0s2.7-1 4 0 2.7 1 4 0 2.7-1 4 0" /></symbol>
      <symbol id="c-power" viewBox="0 0 24 24"><path d="M13.5 2.5L6 13h5.5l-1 8.5L18 11h-5.5z" /></symbol>
      <symbol id="c-other" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" /><path d="M12 7.5v5.5M12 16.5v.1" /></symbol>
    </svg>
  )
}

export function Icon({ name, size, className = '', style }) {
  const s = size ? { width: size, height: size, ...style } : style
  return <svg className={`i ${className}`} style={s} aria-hidden="true"><use href={`#${name}`} /></svg>
}

export const CATEGORY_ICON = {
  Garbage: 'c-garbage', Streetlight: 'c-light', Water: 'c-water', Road: 'c-road',
  Drainage: 'c-drain', Electricity: 'c-power', Other: 'c-other',
}
