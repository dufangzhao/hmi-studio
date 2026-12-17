import { IconInfo } from '../app/icons'
import { Tooltip } from './Tooltip'
import './sectionHint.css'

/** 紧跟小节标题放置，label 只填小节名。 */
export function SectionHint({ label, content }: { label: string; content: string }) {
  if (!content.trim()) return null
  return (
    <Tooltip mode="hint" content={content} className="hmi-section-hint__tooltip">
      <button type="button" className="hmi-section-hint" aria-label={`${label}说明`}>
        <IconInfo size={16} />
      </button>
    </Tooltip>
  )
}
