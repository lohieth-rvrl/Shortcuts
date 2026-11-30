import { useEffect, useRef, useState } from 'react';
import { EMOJIS } from './pageModel.js';

// Calls onClose when the user presses outside `ref` or hits Escape.
export function useDismiss(ref, onClose, active = true) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!active) return undefined;
    const down = (e) => { if (ref.current && !ref.current.contains(e.target)) close.current(); };
    const key = (e) => { if (e.key === 'Escape') close.current(); };
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', down); document.removeEventListener('keydown', key); };
  }, [ref, active]);
}

export function EmojiPicker({ onPick, onRemove, onClose, className = '' }) {
  const ref = useRef(null);
  const [custom, setCustom] = useState('');
  useDismiss(ref, onClose);
  const pick = (e) => { onPick(e); onClose(); };
  return (
    <div className={`pg-pop pg-emoji ${className}`} ref={ref} role="dialog" aria-label="Pick an icon">
      <div className="pg-emoji-top">
        <button type="button" className="pg-chip" onClick={() => pick(EMOJIS[Math.floor(Math.random() * EMOJIS.length)])}>Random</button>
        <input value={custom} maxLength={4} placeholder="Type or paste an emoji" aria-label="Custom emoji"
          onChange={(e) => setCustom(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && custom.trim()) pick(custom.trim()); }} />
        {onRemove && <button type="button" className="pg-chip" onClick={() => { onRemove(); onClose(); }}>Remove</button>}
      </div>
      <div className="pg-emoji-grid">
        {EMOJIS.map((e) => <button key={e} type="button" className="pg-emoji-btn" onClick={() => pick(e)} aria-label={`Use ${e}`}>{e}</button>)}
      </div>
    </div>
  );
}
