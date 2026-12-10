/**
 * Trade API Module - Professional Trading Platform
 * Connects all Deriv API endpoints following official documentation
 * 
 * Uses shared DerivWebSocketClient from deriv-websocket.js for all WebSocket operations.
 * This module handles business logic only - no direct WebSocket management.
 * 
 * @author Senior Quant Developer
 * @version 2.1
 */

// ============================================================================
// PORTFOLIO MANAGEMENT
// ============================================================================

let portfolioSubscriptionId = null;
let openPositions = {};

/**
 * Initialize portfolio monitoring using shared WebSocket client
 */
function initPortfolioWebSocket() {
    if (!window.derivClient) {
        console.error('DerivWebSocketClient not available');
        return;
    }

    console.log('Initializing portfolio monitoring via shared WebSocket');

    // Wait for connection to be ready
    const checkConnection = () => {
        if (window.derivClient.isConnected()) {
            subscribeToPortfolio();
        } else {
            console.log('Waiting for WebSocket connection...');
            setTimeout(checkConnection, 1000);
        }
    };

    // Register message handlers
    window.derivClient.on('portfolio', handlePortfolioMessage);
    window.derivClient.on('contract_update', handleContractUpdate);
    window.derivClient.on('sell', handleSellResponse);

    // Start connection check
    checkConnection();
}

/**
 * Subscribe to portfolio updates (open positions)
 */
function subscribeToPortfolio() {
    if (!window.derivClient || !window.derivClient.isConnected()) {
        console.error('Cannot subscribe: WebSocket not connected');
        return;
    }

    console.log('📊 Subscribing to portfolio updates via shared client');
    window.derivClient.subscribeToPortfolio();
}

/**
 * Handle portfolio messages from WebSocket
 */
function handlePortfolioMessage(message) {
    const data = message.portfolio || message;
    
    if (data.contracts) {
        // Update open positions
        openPositions = {};
        data.contracts.forEach(contract => {
            openPositions[contract.contract_id] = contract;
        });
        
        // Store subscription ID
        if (message.subscription && message.subscription.id) {
            portfolioSubscriptionId = message.subscription.id;
        }
        
        // Update UI
        renderPortfolio(data.contracts);
    }
}

/**
 * Render portfolio in the UI
 */
function renderPortfolio(contracts) {
    const portfolioContainer = document.getElementById('open-positions-container');
    
    if (!portfolioContainer) return;
    
    if (!contracts || contracts.length === 0) {
        portfolioContainer.innerHTML = `
            <div class="text-center py-8">
                <svg class="w-12 h-12 mx-auto text-gray-300 mb-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M20 13V6a2 2 0 00-2-2H6a2 2 0 00-2 2v7m16 0v5a2 2 0 01-2 2H6a2 2 0 01-2-2v-5m16 0h-2.586a1 1 0 00-.707.293l-2.414 2.414a1 1 0 01-.707.293h-3.172a1 1 0 01-.707-.293l-2.414-2.414A1 1 0 006.586 13H4"/>
                </svg>
                <p class="text-sm text-gray-500 font-medium">No open positions</p>
                <p class="text-xs text-gray-400 mt-1">Your active contracts will appear here</p>
            </div>
        `;
        return;
    }
    
    const html = contracts.map(contract => {
        const pnl = parseFloat(contract.profit || 0);
        const pnlClass = pnl >= 0 ? 'text-green-600' : 'text-red-600';
        const pnlIcon = pnl >= 0 ? '📈' : '📉';
        
        const canSell = isContractSellable(contract.contract_type);
        
        return `
            <div class="p-4 bg-white border border-gray-200 rounded-xl hover:shadow-md transition-shadow" data-contract-id="${contract.contract_id}">
                <div class="flex items-start justify-between mb-3">
                    <div class="flex-1">
                        <div class="flex items-center gap-2 mb-1">
                            <span class="text-xs font-bold text-gray-900">${contract.contract_type}</span>
                            <span class="text-xs text-gray-500">•</span>
                            <span class="text-xs text-gray-600">${contract.symbol || 'N/A'}</span>
                        </div>
                        <p class="text-xs text-gray-500 line-clamp-2">${contract.longcode || 'N/A'}</p>
                    </div>
                    ${canSell ? `
                        <button 
                            onclick="showSellModal('${contract.contract_id}')" 
                            class="ml-3 px-3 py-1.5 bg-red-50 text-red-600 hover:bg-red-100 border border-red-200 rounded-lg text-xs font-semibold transition-colors"
                        >
                            Close
                        </button>
                    ` : ''}
                </div>
                
                <div class="grid grid-cols-3 gap-3">
                    <div>
                        <p class="text-xs text-gray-500 font-medium mb-1">Buy Price</p>
                        <p class="text-sm font-bold text-gray-900 tabular-nums">$${parseFloat(contract.buy_price || 0).toFixed(2)}</p>
                    </div>
                    <div>
                        <p class="text-xs text-gray-500 font-medium mb-1">Current</p>
                        <p class="text-sm font-bold text-gray-900 tabular-nums">$${parseFloat(contract.bid_price || 0).toFixed(2)}</p>
                    </div>
                    <div>
                        <p class="text-xs text-gray-500 font-medium mb-1">P/L</p>
                        <p class="text-sm font-bold ${pnlClass} tabular-nums">${pnlIcon} $${Math.abs(pnl).toFixed(2)}</p>
                    </div>
                </div>
                
                <div class="mt-3 pt-3 border-t border-gray-100">
                    <div class="flex items-center justify-between text-xs">
                        <span class="text-gray-500">ID: ${contract.contract_id}</span>
                        <span class="text-gray-400">${formatTimeRemaining(contract.expiry_time)}</span>
                    </div>
                </div>
            </div>
        `;
    }).join('');
    
    portfolioContainer.innerHTML = html;
}

/**
 * Determine if a contract type can be sold early
 * Based on Deriv API documentation
 */
function isContractSellable(contractType) {
    // Contract types that CANNOT be sold early
    const nonSellableTypes = [
        'DIGITDIFF', 'DIGITMATCH', 'DIGITEVEN', 'DIGITODD', 
        'DIGITOVER', 'DIGITUNDER', 'TICKHIGH', 'TICKLOW',
        'ASIANU', 'ASIAND', 'RESETCALL', 'RESETPUT'
    ];
    
    return !nonSellableTypes.includes(contractType);
}

/**
 * Subscribe to specific contract updates
 */
function subscribeToContract(contractId) {
    if (!window.derivClient || !window.derivClient.isConnected()) {
        console.error('Cannot subscribe: WebSocket not connected');
        return;
    }

    window.derivClient.subscribeToContract(contractId);
}

/**
 * Handle contract update
 */
function handleContractUpdate(message) {
    const contract = message.proposal_open_contract || message;
    
    // Update in-memory position
    if (contract && contract.contract_id) {
        openPositions[contract.contract_id] = contract;
        
        // Update UI for specific contract
        const contractElement = document.querySelector(`[data-contract-id="${contract.contract_id}"]`);
        if (contractElement) {
            // Update real-time PnL
            const pnl = parseFloat(contract.profit || 0);
            const pnlElement = contractElement.querySelector('.tabular-nums.font-bold');
            if (pnlElement) {
                pnlElement.textContent = `${pnl >= 0 ? '📈' : '📉'} $${Math.abs(pnl).toFixed(2)}`;
                pnlElement.className = `text-sm font-bold ${pnl >= 0 ? 'text-green-600' : 'text-red-600'} tabular-nums`;
            }
        }
    }
}

// ============================================================================
// SELL CONTRACT
// ============================================================================

let currentSellContractId = null;

/**
 * Show sell confirmation modal
 */
async function showSellModal(contractId) {
    currentSellContractId = contractId;
    const contract = openPositions[contractId];
    
    if (!contract) {
        showNotification('Contract not found', 'error');
        return;
    }
    
    const modal = document.getElementById('sell-modal');
    if (!modal) {
        console.error('Sell modal not found in DOM');
        return;
    }
    
    // Populate modal with contract details
    document.getElementById('sell-contract-type').textContent = contract.contract_type;
    document.getElementById('sell-symbol').textContent = contract.symbol || 'N/A';
    document.getElementById('sell-buy-price').textContent = '$' + parseFloat(contract.buy_price || 0).toFixed(2);
    document.getElementById('sell-current-price').textContent = '$' + parseFloat(contract.bid_price || 0).toFixed(2);
    
    const pnl = parseFloat(contract.profit || 0);
    const pnlElement = document.getElementById('sell-profit');
    pnlElement.textContent = '$' + Math.abs(pnl).toFixed(2);
    pnlElement.className = pnl >= 0 ? 'text-xl font-bold text-green-600 tabular-nums' : 'text-xl font-bold text-red-600 tabular-nums';
    
    modal.classList.remove('hidden');
}

/**
 * Hide sell modal
 */
function hideSellModal() {
    const modal = document.getElementById('sell-modal');
    if (modal) {
        modal.classList.add('hidden');
    }
    currentSellContractId = null;
}

/**
 * Execute sell contract
 */
async function executeSell() {
    if (!currentSellContractId) {
        showNotification('No contract selected', 'error');
        return;
    }
    
    const contract = openPositions[currentSellContractId];
    if (!contract) {
        showNotification('Contract not found', 'error');
        return;
    }
    
    if (!window.derivClient || !window.derivClient.isConnected()) {
        showNotification('WebSocket not connected', 'error');
        return;
    }
    
    try {
        const confirmBtn = document.getElementById('confirm-sell-btn');
        confirmBtn.disabled = true;
        confirmBtn.textContent = 'Selling...';
        
        // Get sell message from backend
        const response = await fetch('/api/sell', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                contract_id: parseInt(currentSellContractId),
                price: parseFloat(contract.bid_price || 0)
            })
        });
        
        const data = await response.json();
        
        if (data.status === 'success' && data.sell_message) {
            // Send sell request via shared WebSocket client
            await window.derivClient.send(data.sell_message);
            
            hideSellModal();
            showNotification('✅ Sell order sent successfully!', 'success');
            
            // Refresh portfolio after 2 seconds
            setTimeout(() => {
                subscribeToPortfolio();
            }, 2000);
        } else {
            throw new Error(data.message || 'Failed to prepare sell request');
        }
        
    } catch (error) {
        console.error('Sell failed:', error);
        showNotification('Failed to execute sell: ' + error.message, 'error');
    } finally {
        const confirmBtn = document.getElementById('confirm-sell-btn');
        confirmBtn.disabled = false;
        confirmBtn.textContent = 'Confirm Sell';
    }
}

/**
 * Handle sell response from WebSocket
 */
function handleSellResponse(message) {
    const sellData = message.sell || message;
    
    if (sellData && sellData.transaction_id) {
        showNotification(`✅ Contract sold successfully! Transaction ID: ${sellData.transaction_id}`, 'success');
        
        // Remove from open positions
        delete openPositions[sellData.contract_id];
        
        // Refresh portfolio
        subscribeToPortfolio();
    }
}

// ============================================================================
// HELPER FUNCTIONS
// ============================================================================

/**
 * Load dynamic contract types from API
 */
async function loadContractTypes() {
    try {
        const response = await fetch('/api/contracts', {
            credentials: 'same-origin'
        });
        
        const data = await response.json();
        
        if (data.status === 'success' && data.contract_types) {
            populateContractTypeDropdown(data.contract_types, data.contract_categories);
        }
    } catch (error) {
        console.error('Failed to load contract types:', error);
    }
}

/**
 * Populate contract type dropdown
 */
function populateContractTypeDropdown(contractTypes, categories) {
    const dropdown = document.getElementById('contract-type');
    if (!dropdown) return;
    
    // Clear existing options
    dropdown.innerHTML = '';
    
    // Group by category for better UX
    const categoryLabels = {
        'rise_fall': '📈 Rise/Fall',
        'higher_lower': '⬆️ Higher/Lower',
        'matches_differs': '🎯 Matches/Differs',
        'even_odd': '⚖️ Even/Odd',
        'over_under': '📊 Over/Under',
        'touch': '👆 Touch/No Touch',
        'ends': '🎪 Ends In/Out',
        'stays': '🔒 Stays Between',
        'multipliers': '⚡ Multipliers',
        'accumulators': '📈 Accumulators'
    };
    
    Object.keys(categories).forEach(categoryKey => {
        const categoryTypes = categories[categoryKey];
        const categoryLabel = categoryLabels[categoryKey] || categoryKey;
        
        // Add optgroup
        const optgroup = document.createElement('optgroup');
        optgroup.label = categoryLabel;
        
        categoryTypes.forEach(type => {
            if (contractTypes.includes(type)) {
                const option = document.createElement('option');
                option.value = type;
                option.textContent = type;
                optgroup.appendChild(option);
            }
        });
        
        dropdown.appendChild(optgroup);
    });
}

// ============================================================================
// HELPER FUNCTIONS
// ============================================================================

/**
 * Format time remaining for contract
 */
function formatTimeRemaining(expiryTime) {
    if (!expiryTime) return 'N/A';
    
    const now = Math.floor(Date.now() / 1000);
    const remaining = expiryTime - now;
    
    if (remaining <= 0) return 'Expired';
    
    const hours = Math.floor(remaining / 3600);
    const minutes = Math.floor((remaining % 3600) / 60);
    const seconds = remaining % 60;
    
    if (hours > 0) return `${hours}h ${minutes}m`;
    if (minutes > 0) return `${minutes}m ${seconds}s`;
    return `${seconds}s`;
}

/**
 * Show notification (integrate with existing notification system)
 */
function showNotification(message, type = 'info') {
    console.log(`[${type.toUpperCase()}] ${message}`);
    
    // Try to use existing notification system
    if (typeof window.showNotificationCenter === 'function') {
        window.showNotificationCenter(message, type);
    }
    
    // Fallback: simple toast
    const toast = document.createElement('div');
    toast.className = `fixed top-4 right-4 z-50 px-6 py-4 rounded-xl shadow-2xl border-2 max-w-md animate-fade-in ${
        type === 'success' ? 'bg-green-50 border-green-500 text-green-900' :
        type === 'error' ? 'bg-red-50 border-red-500 text-red-900' :
        'bg-blue-50 border-blue-500 text-blue-900'
    }`;
    toast.textContent = message;
    document.body.appendChild(toast);
    
    setTimeout(() => {
        toast.classList.add('animate-fade-out');
        setTimeout(() => toast.remove(), 300);
    }, 4000);
}

/**
 * Cleanup subscriptions on page unload
 */
function cleanupSubscriptions() {
    console.log('Cleaning up trade-api subscriptions');
    
    // Unsubscribe from portfolio if we have subscription ID
    if (portfolioSubscriptionId && window.derivClient) {
        window.derivClient.unsubscribe(portfolioSubscriptionId);
    }
    
    // Remove event handlers
    if (window.derivClient) {
        // Note: These won't work because we don't have handler references
        // But the derivClient cleanup will handle WebSocket closure
        console.log('DerivClient will handle WebSocket cleanup');
    }
}

// ============================================================================
// INITIALIZATION
// ============================================================================

// Initialize on page load
document.addEventListener('DOMContentLoaded', () => {
    console.log('🚀 Trade API Module initialized (using shared WebSocket client)');
    
    // Initialize portfolio monitoring via shared client
    // Delay slightly to ensure derivClient is ready
    setTimeout(() => {
        initPortfolioWebSocket();
    }, 500);
    
    // Load dynamic contract types
    loadContractTypes();
});

// Cleanup on page unload
window.addEventListener('beforeunload', cleanupSubscriptions);

// Export functions for global use
window.tradeAPI = {
    initPortfolioWebSocket,
    subscribeToPortfolio,
    subscribeToContract,
    showSellModal,
    hideSellModal,
    executeSell,
    loadContractTypes,
    cleanupSubscriptions
};
