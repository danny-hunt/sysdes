import { useUiStore } from './state/uiStore'
import { EditorScreen } from './ui/screens/EditorScreen'
import { HomeScreen } from './ui/screens/HomeScreen'

export default function App() {
  const screen = useUiStore((s) => s.screen)
  return screen === 'home' ? <HomeScreen /> : <EditorScreen />
}
