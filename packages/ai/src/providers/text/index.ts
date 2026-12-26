import type { TextProvider } from '../types'
import { dashscopeText } from './dashscope'
import { minimaxChinaText, minimaxText } from './minimax'
import { openaiText } from './openai'

export const textProviders: Record<string, TextProvider> = {
  [dashscopeText.id]: dashscopeText,
  [minimaxText.id]: minimaxText,
  [minimaxChinaText.id]: minimaxChinaText,
  [openaiText.id]: openaiText
}

export const defaultTextProvider = dashscopeText.id
