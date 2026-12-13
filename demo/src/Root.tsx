import { Composition, Still } from 'remotion'
import { Demo, demoSeconds } from './Demo'
import { Loop, loopSeconds } from './Loop'
import { Phones } from './Phones'
import { loadTracks } from './tracks'
import './theme'

export const Root: React.FC = () => (
  <>
  <Composition
    id="Demo"
    component={Demo}
    width={1920}
    height={1080}
    fps={60}
    durationInFrames={60}
    defaultProps={{ tracks: {} }}
    calculateMetadata={async ({ props }) => {
      const tracks = await loadTracks()
      return { props: { ...props, tracks }, durationInFrames: Math.round(demoSeconds(tracks) * 60) }
    }}
  />
  <Composition
    id="Loop"
    component={Loop}
    width={1920}
    height={1080}
    fps={60}
    durationInFrames={60}
    defaultProps={{ tracks: {} }}
    calculateMetadata={async ({ props }) => {
      const tracks = await loadTracks()
      return { props: { ...props, tracks }, durationInFrames: Math.round(loopSeconds({ tracks }) * 60) }
    }}
  />
  <Still id="Phones" component={Phones} width={1920} height={1080} defaultProps={{ theme: 'dark' as 'dark' | 'light' }} />
  </>
)
