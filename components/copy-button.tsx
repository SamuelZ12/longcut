'use client';

import { useEffect, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { Tooltip } from './ui/tooltip';
import { Button } from './ui/button';

export function CopyButton({ text, size, className }: { text: string; size: 'icon' | 'sm'; className: string }) {
  const [copies, setCopies] = useState(0);
  useEffect(() => {
    if (!copies) return;
    const timeout = setTimeout(() => setCopies(0), 2000);
    return () => clearTimeout(timeout);
  }, [copies]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopies(n => n + 1);
    } catch (error) {
      console.error('Failed to copy:', error);
    }
  }

  const { Icon, label } = copies ? { Icon: Check, label: 'Copied!' } : { Icon: Copy, label: 'Copy' };
  return (
    <Tooltip label={<p className="text-xs">{label}</p>}>
      <Button variant="ghost" aria-label={label} size={size} onClick={copy} className={className}>
        <Icon className="h-4 w-4" />
      </Button>
    </Tooltip>
  );
}
