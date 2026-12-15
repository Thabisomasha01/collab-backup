import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'

export default defineConfig([
  globalIgnores(['dist']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      globals: globals.browser,
    },
  },
  {
    files: [
      'src/components/Brainstorm/Brainstorm.tsx',
      'src/components/CalendarGrid/CalendarGrid.tsx',
      'src/components/Header/Header.tsx',
      'src/components/Home/Home.tsx',
      'src/components/MeetingModal/MeetingModal.tsx',
      'src/components/Modals/Modals.tsx',
      'src/components/Notifications/Notifications.tsx',
      'src/components/ProjectBoard/ProjectBoard.tsx',
      'src/components/ProjectBoard/ProjectOverview.tsx',
      'src/components/ProjectBoard/TaskDetails.tsx',
      'src/components/ProjectProgressAside/ProjectProgressAside.tsx',
      'src/components/ProjectStickyNotes/ProjectStickyNotes.tsx',
      'src/components/Settings/Settings.tsx',
      'src/components/TaskMediaEditor/TaskMediaEditor.tsx',
      'src/components/WorkspaceConsole/WorkspaceConsole.tsx',
      'src/context/DashboardContext.tsx',
      'src/utils/fileIcons.tsx',
      'src/utils/icons.tsx',
    ],
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': 'off',
      'no-useless-assignment': 'off',
      'react-hooks/set-state-in-effect': 'off',
      'react-hooks/refs': 'off',
      'react-hooks/purity': 'off',
      'react-hooks/preserve-manual-memoization': 'off',
      'react-refresh/only-export-components': 'off',
    },
  },
])
