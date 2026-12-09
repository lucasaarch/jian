import { AppView } from './components/app/AppView';
import { useAppRuntime } from './hooks/useAppRuntime';

/** Connects application services and hands their state to the screen-level view. */
export default function App() {
  const runtime = useAppRuntime();

  return <AppView runtime={runtime} />;
}
