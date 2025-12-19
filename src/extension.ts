// The module 'vscode' contains the VS Code extensibility API
// Import the module and reference it with the alias vscode in your code below
import * as vscode from 'vscode';
import { GoogleGenerativeAI } from '@google/generative-ai';

// Diagnostics collection to show errors
let diagnosticCollection: vscode.DiagnosticCollection;

// This method is called when your extension is activated
export function activate(context: vscode.ExtensionContext) {
	console.log('🚀 SampleML extension is now active!');
	vscode.window.showInformationMessage('SampleML is active!');

	// Create diagnostics collection
	diagnosticCollection = vscode.languages.createDiagnosticCollection('sampleml');
	context.subscriptions.push(diagnosticCollection);

	// Register command to analyze code
	const analyzeCommand = vscode.commands.registerCommand('sampleml.analyzeCode', async () => {
		const editor = vscode.window.activeTextEditor;
		if (!editor) {
			vscode.window.showErrorMessage('No active editor found!');
			return;
		}

		const document = editor.document;
		if (document.languageId !== 'javascript' && document.languageId !== 'typescript') {
			vscode.window.showWarningMessage('This extension only works with JavaScript and TypeScript files.');
			return;
		}

		await analyzeDocument(document);
	});

	context.subscriptions.push(analyzeCommand);

	// Register code action provider for lightbulb fixes
	const codeActionProvider = vscode.languages.registerCodeActionsProvider(
		{ language: 'javascript' },
		new CodeFixProvider(),
		{ providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }
	);

	const codeActionProviderTS = vscode.languages.registerCodeActionsProvider(
		{ language: 'typescript' },
		new CodeFixProvider(),
		{ providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }
	);

	context.subscriptions.push(codeActionProvider, codeActionProviderTS);

	// Register command to apply fix
	const applyFixCommand = vscode.commands.registerCommand('sampleml.applyFix', async (document: vscode.TextDocument, diagnostic: vscode.Diagnostic) => {
		const config = vscode.workspace.getConfiguration('sampleml');
		const apiKey = config.get<string>('geminiApiKey');

		if (!apiKey) {
			vscode.window.showErrorMessage('API key not configured');
			return;
		}

		const line = document.lineAt(diagnostic.range.start.line);
		const lineText = line.text;

		try {
			const genAI = new GoogleGenerativeAI(apiKey);
			const model = genAI.getGenerativeModel({ model: 'gemini-2.5-flash-lite' });

			const prompt = `Fix this code line. Return ONLY the corrected line with proper indentation, no explanations or markdown.

Error: ${diagnostic.message}
Suggestion: ${diagnostic.code}
Code line: ${lineText}

Return ONLY the fixed code line:`;

			const result = await model.generateContent(prompt);
			const response = result.response;
			let fixedLine = response.text().trim();
			
			// Remove code block markers if present
			fixedLine = fixedLine.replace(/```[a-z]*\n?/g, '').replace(/```/g, '').trim();
			
			const editor = vscode.window.activeTextEditor;
			if (editor && editor.document === document) {
				await editor.edit(editBuilder => {
					editBuilder.replace(line.range, fixedLine);
				});
				vscode.window.showInformationMessage('✅ AI fix applied!');
				// Re-analyze to clear the diagnostic
				setTimeout(() => analyzeDocument(document), 500);
			}
		} catch (error) {
			vscode.window.showErrorMessage(`Error applying fix: ${error}`);
		}
	});

	context.subscriptions.push(applyFixCommand);

	// Auto-analyze when file is opened or saved
	context.subscriptions.push(
		vscode.workspace.onDidOpenTextDocument(doc => {
			if (doc.languageId === 'javascript' || doc.languageId === 'typescript') {
				analyzeDocument(doc);
			}
		})
	);

	context.subscriptions.push(
		vscode.workspace.onDidSaveTextDocument(doc => {
			if (doc.languageId === 'javascript' || doc.languageId === 'typescript') {
				analyzeDocument(doc);
			}
		})
	);
}

// Rate limiting
let lastAnalysisTime = 0;
const MIN_ANALYSIS_INTERVAL = 5000; // 5 seconds between analyses

// Analyze document for errors using Gemini
async function analyzeDocument(document: vscode.TextDocument) {
	console.log('📝 Analyzing document:', document.fileName);
	
	// Rate limiting check
	const now = Date.now();
	if (now - lastAnalysisTime < MIN_ANALYSIS_INTERVAL) {
		console.log('⏱️ Skipping analysis - too soon since last call');
		return;
	}
	lastAnalysisTime = now;
	
	const config = vscode.workspace.getConfiguration('sampleml');
	const apiKey = config.get<string>('geminiApiKey');

	console.log('🔑 API Key configured:', apiKey ? 'Yes' : 'No');

	if (!apiKey) {
		vscode.window.showErrorMessage('Please set your Google AI Studio API key in settings (sampleml.geminiApiKey)');
		return;
	}

	const code = document.getText();
	console.log('📄 Code length:', code.length);
	
	try {
		console.log('🤖 Calling Gemini API...');
		const genAI = new GoogleGenerativeAI(apiKey);
		
		// Use gemini-2.5-flash-lite model
		const model = genAI.getGenerativeModel({ model: 'gemini-2.5-flash-lite' });
		console.log('✅ Using model: gemini-2.5-flash-lite');

		const prompt = `You are a code analyzer. Analyze this ${document.languageId} code and identify syntax errors, undefined variables, or common mistakes. 

Return ONLY a JSON array of errors in this exact format:
[
  {
    "line": 5,
    "message": "Missing semicolon",
    "severity": "error",
    "suggestion": "Add semicolon at end of line"
  }
]

If no errors found, return: []

Code to analyze:
\`\`\`${document.languageId}
${code}
\`\`\`

Return ONLY the JSON array, no other text.`;

		const result = await model.generateContent(prompt);
		const response = result.response;
		const responseText = response.text().trim();

		console.log('✅ Gemini response received');
		console.log('Response preview:', responseText.substring(0, 200));

		// Parse Gemini's response
		if (responseText) {
			
			// Extract JSON from response (in case Gemini adds explanation)
			const jsonMatch = responseText.match(/\[[\s\S]*\]/);
			if (!jsonMatch) {
				diagnosticCollection.clear();
				return;
			}

			const errors = JSON.parse(jsonMatch[0]);
			const diagnostics: vscode.Diagnostic[] = [];

			console.log('🔍 Found errors:', errors.length);

			for (const error of errors) {
				const line = Math.max(0, error.line - 1); // Convert to 0-based
				const range = document.lineAt(line).range;
				const diagnostic = new vscode.Diagnostic(
					range,
					error.message,
					error.severity === 'error' ? vscode.DiagnosticSeverity.Error : vscode.DiagnosticSeverity.Warning
				);
				diagnostic.source = 'SampleML';
				diagnostic.code = error.suggestion; // Store suggestion in code field
				diagnostics.push(diagnostic);
			}

			diagnosticCollection.set(document.uri, diagnostics);
			console.log('✨ Diagnostics set:', diagnostics.length);
		}

	} catch (error: any) {
		console.error('❌ Error analyzing code:', error);
		
		// Better error messages for common issues
		let errorMessage = 'Error analyzing code: ';
		
		if (error.message?.includes('429') || error.message?.toLowerCase().includes('quota') || error.message?.toLowerCase().includes('rate limit')) {
			errorMessage = '⏱️ Gemini API rate limit exceeded. Free tier has strict limits. Try again in a few minutes.';
		} else if (error.message?.toLowerCase().includes('api key')) {
			errorMessage = '🔑 Invalid API key. Please check your Google AI Studio API key in settings.';
		} else if (error.message?.toLowerCase().includes('billing') || error.message?.toLowerCase().includes('resource exhausted')) {
			errorMessage = '💳 Gemini API quota exhausted. The free tier has daily limits. Please wait or upgrade your plan.';
		} else {
			errorMessage += error.message || error.toString();
		}
		
		vscode.window.showErrorMessage(errorMessage);
	}
}

// Code action provider to show lightbulb and apply fixes
class CodeFixProvider implements vscode.CodeActionProvider {
	async provideCodeActions(
		document: vscode.TextDocument,
		range: vscode.Range | vscode.Selection,
		context: vscode.CodeActionContext
	): Promise<vscode.CodeAction[]> {
		const codeActions: vscode.CodeAction[] = [];

		// Check if there are diagnostics at this location
		for (const diagnostic of context.diagnostics) {
			if (diagnostic.source === 'SampleML' && diagnostic.code) {
				const fix = new vscode.CodeAction(
					`Fix: ${diagnostic.code}`,
					vscode.CodeActionKind.QuickFix
				);
				fix.diagnostics = [diagnostic];
				fix.command = {
					command: 'sampleml.applyFix',
					title: 'Apply AI-suggested fix',
					arguments: [document, diagnostic]
				};
				codeActions.push(fix);
			}
		}

		return codeActions;
	}
}

// This method is called when your extension is deactivated
export function deactivate() {
	if (diagnosticCollection) {
		diagnosticCollection.dispose();
	}
}

