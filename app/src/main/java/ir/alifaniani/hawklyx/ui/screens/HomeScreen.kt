package ir.alifaniani.hawklyx.ui.screens

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.Schedule
import androidx.compose.material.icons.filled.Translate
import androidx.compose.material.icons.filled.Widgets
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.ripple
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.material.icons.filled.ArrowDownward
import androidx.compose.material.icons.filled.ArrowForward
import androidx.compose.material.icons.filled.ArrowUpward
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import ir.alifaniani.hawklyx.R
import ir.alifaniani.hawklyx.data.model.BrentPriceObservation
import ir.alifaniani.hawklyx.data.model.DataFreshnessStatus
import ir.alifaniani.hawklyx.data.model.PriceUiState
import ir.alifaniani.hawklyx.data.model.HistoryRange
import ir.alifaniani.hawklyx.data.model.HistoryUiState
import ir.alifaniani.hawklyx.data.schedule.UtcRefreshSchedule
import ir.alifaniani.hawklyx.domain.HawklyxPriceColorResolver
import ir.alifaniani.hawklyx.domain.PriceChange24h
import ir.alifaniani.hawklyx.domain.PriceChangeDirection
import ir.alifaniani.hawklyx.ui.components.HawklyxCircleLoader
import ir.alifaniani.hawklyx.ui.components.HawklyxMeridianLoader
import ir.alifaniani.hawklyx.ui.components.MarketHistoryChart
import ir.alifaniani.hawklyx.ui.theme.HawklyxAmber
import ir.alifaniani.hawklyx.ui.theme.HawklyxBorder
import ir.alifaniani.hawklyx.ui.theme.HawklyxButtonClosedBorder
import ir.alifaniani.hawklyx.ui.theme.HawklyxButtonClosedContainer
import ir.alifaniani.hawklyx.ui.theme.HawklyxButtonClosedContent
import ir.alifaniani.hawklyx.ui.theme.HawklyxButtonDisabledBorder
import ir.alifaniani.hawklyx.ui.theme.HawklyxButtonDisabledContainer
import ir.alifaniani.hawklyx.ui.theme.HawklyxButtonEmeraldBorder
import ir.alifaniani.hawklyx.ui.theme.HawklyxButtonEmeraldContainer
import ir.alifaniani.hawklyx.ui.theme.HawklyxDarkBackground
import ir.alifaniani.hawklyx.ui.theme.HawklyxEmerald
import ir.alifaniani.hawklyx.ui.theme.HawklyxRed
import ir.alifaniani.hawklyx.ui.theme.HawklyxSurface
import ir.alifaniani.hawklyx.ui.theme.HawklyxSurfaceVariant
import ir.alifaniani.hawklyx.ui.theme.HawklyxTextMuted
import ir.alifaniani.hawklyx.ui.theme.HawklyxTextPrimary
import ir.alifaniani.hawklyx.ui.theme.HawklyxTextSecondary
import ir.alifaniani.hawklyx.util.AppLanguage
import ir.alifaniani.hawklyx.util.HawklyxTimeUtils
import ir.alifaniani.hawklyx.util.LocalAppLanguage
import ir.alifaniani.hawklyx.util.appString
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

@Composable
fun HomeScreen(
    uiState: PriceUiState,
    historyUiState: HistoryUiState = HistoryUiState(),
    onNavigateToAbout: () -> Unit,
    onSelectRange: (HistoryRange) -> Unit = {},
    onSelectLanguage: (AppLanguage) -> Unit = {},
    modifier: Modifier = Modifier
) {
    val scrollState = rememberScrollState()

    Column(
        modifier = modifier
            .fillMaxSize()
            .background(HawklyxDarkBackground)
            .verticalScroll(scrollState)
            .padding(horizontal = 20.dp, vertical = 16.dp),
        verticalArrangement = Arrangement.spacedBy(18.dp)
    ) {
        // 1. Top Branding, Language Selector & About unified action bar
        TopBrandingHeader(
            onNavigateToAbout = onNavigateToAbout,
            onSelectLanguage = onSelectLanguage
        )

        // 2. Initial Loading state when awaiting first sync without cached data
        if (uiState.observation == null && uiState.isRefreshing) {
            InitialLoadingCard()
        } else {
            // 3. Dominant Hero Brent Crude Price Card
            HeroPriceCard(
                uiState = uiState
            )

            // 4. Scheduled Cadence Card
            ScheduledCadenceCard(uiState = uiState)

            // 5. Market History Chart (Area/Line with genuine observations)
            MarketHistoryChart(
                historyUiState = historyUiState,
                currentObservation = uiState.observation,
                status = uiState.status,
                isMarketClosed = uiState.isMarketClosed,
                sessionDirection = uiState.sessionPriceState.direction,
                isBaselineAvailable = uiState.sessionPriceState.isAvailable,
                onSelectRange = onSelectRange
            )

            // 6. Market Provenance & Architecture Specifications
            MarketProvenanceCard(observation = uiState.observation)
        }

        Spacer(modifier = Modifier.height(16.dp))
    }
}

@Composable
private fun TopBrandingHeader(
    onNavigateToAbout: () -> Unit,
    onSelectLanguage: (AppLanguage) -> Unit
) {
    val currentLanguage = LocalAppLanguage.current
    val isRtl = currentLanguage.isRtl
    var languageMenuExpanded by remember { mutableStateOf(false) }
    val actionGroupShape = RoundedCornerShape(12.dp)

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 4.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Row(
            modifier = Modifier.weight(1f, fill = false),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Image(
                painter = painterResource(id = R.drawable.hawklyx_logo),
                contentDescription = appString(R.string.cd_hawklyx_logo),
                modifier = Modifier.size(60.dp),
                contentScale = ContentScale.Fit
            )
            Spacer(modifier = Modifier.width(14.dp))
            Column {
                Text(
                    text = appString(R.string.app_name),
                    style = MaterialTheme.typography.titleLarge.copy(
                        fontWeight = FontWeight.Bold,
                        letterSpacing = 2.sp,
                        color = HawklyxTextPrimary
                    )
                )
                Text(
                    text = appString(R.string.app_subtitle),
                    style = MaterialTheme.typography.labelSmall.copy(
                        letterSpacing = if (isRtl) 0.sp else 0.5.sp,
                        color = HawklyxTextSecondary
                    )
                )
            }
        }

        Spacer(modifier = Modifier.width(12.dp))

        // Unified compact action bar: full-surface bounded ripple on each segment
        Row(
            modifier = Modifier
                .height(44.dp)
                .clip(actionGroupShape)
                .background(HawklyxSurfaceVariant)
                .border(1.dp, HawklyxBorder, actionGroupShape),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Box(
                modifier = Modifier
                    .width(46.dp)
                    .fillMaxHeight()
                    .background(
                        if (languageMenuExpanded) HawklyxEmerald.copy(alpha = 0.12f) else Color.Transparent
                    )
                    .clickable(
                        interactionSource = remember { MutableInteractionSource() },
                        indication = ripple(bounded = true, color = HawklyxEmerald),
                        role = Role.Button,
                        onClick = { languageMenuExpanded = true }
                    ),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    imageVector = Icons.Default.Translate,
                    contentDescription = appString(R.string.cd_switch_language),
                    tint = HawklyxEmerald,
                    modifier = Modifier.size(19.dp)
                )

                DropdownMenu(
                    expanded = languageMenuExpanded,
                    onDismissRequest = { languageMenuExpanded = false },
                    shape = RoundedCornerShape(12.dp),
                    containerColor = HawklyxSurface,
                    border = BorderStroke(1.dp, HawklyxBorder),
                    shadowElevation = 8.dp,
                    tonalElevation = 0.dp,
                    modifier = Modifier.widthIn(min = 148.dp)
                ) {
                    val languageOptions = listOf(
                        Triple(AppLanguage.ENGLISH, "English", LayoutDirection.Ltr),
                        Triple(AppLanguage.PERSIAN, "فارسی", LayoutDirection.Rtl)
                    )
                    languageOptions.forEach { (language, label, optionDirection) ->
                        val isSelected = language == currentLanguage
                        DropdownMenuItem(
                            modifier = Modifier
                                .padding(horizontal = 6.dp)
                                .clip(RoundedCornerShape(8.dp))
                                .background(
                                    if (isSelected) HawklyxEmerald.copy(alpha = 0.12f) else Color.Transparent
                                ),
                            text = {
                                CompositionLocalProvider(LocalLayoutDirection provides optionDirection) {
                                    Text(
                                        text = label,
                                        style = MaterialTheme.typography.bodyMedium.copy(
                                            fontSize = 14.sp,
                                            fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Medium,
                                            color = if (isSelected) HawklyxEmerald else HawklyxTextPrimary,
                                            letterSpacing = 0.sp
                                        )
                                    )
                                }
                            },
                            trailingIcon = if (isSelected) {
                                {
                                    Icon(
                                        imageVector = Icons.Default.Check,
                                        contentDescription = null,
                                        tint = HawklyxEmerald,
                                        modifier = Modifier.size(17.dp)
                                    )
                                }
                            } else {
                                null
                            },
                            onClick = {
                                languageMenuExpanded = false
                                if (language != currentLanguage) {
                                    onSelectLanguage(language)
                                }
                            }
                        )
                    }
                }
            }

            Box(
                modifier = Modifier
                    .width(1.dp)
                    .height(22.dp)
                    .background(HawklyxBorder)
            )

            Box(
                modifier = Modifier
                    .width(46.dp)
                    .fillMaxHeight()
                    .clickable(
                        interactionSource = remember { MutableInteractionSource() },
                        indication = ripple(bounded = true, color = HawklyxTextPrimary),
                        role = Role.Button,
                        onClick = onNavigateToAbout
                    ),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    imageVector = Icons.Default.Info,
                    contentDescription = appString(R.string.cd_about_button),
                    tint = HawklyxTextSecondary,
                    modifier = Modifier.size(20.dp)
                )
            }
        }
    }
}

@Composable
private fun InitialLoadingCard() {
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(20.dp))
            .background(HawklyxSurface)
            .border(1.dp, HawklyxBorder, RoundedCornerShape(20.dp))
            .padding(36.dp),
        contentAlignment = Alignment.Center
    ) {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(16.dp)
        ) {
            HawklyxCircleLoader(size = 54.dp, strokeWidth = 3.5.dp)
            Text(
                text = appString(R.string.loading_connecting),
                style = MaterialTheme.typography.bodyMedium.copy(
                    fontWeight = FontWeight.Medium,
                    color = HawklyxTextPrimary,
                    textAlign = TextAlign.Center
                )
            )
            Text(
                text = appString(R.string.loading_synchronizing),
                style = MaterialTheme.typography.labelSmall.copy(
                    color = HawklyxTextMuted,
                    textAlign = TextAlign.Center
                )
            )
        }
    }
}

@Composable
private fun HeroPriceCard(
    uiState: PriceUiState
) {
    val observation = uiState.observation
    val status = uiState.status
    val isClosed = uiState.isMarketClosed
    val isRefreshing = uiState.isRefreshing
    val isRtl = LocalAppLanguage.current.isRtl
    val statusMessage = resolveLocalizedStatusMessage(uiState)

    val priceColor = HawklyxPriceColorResolver.resolveComposeColor(
        observation = observation,
        status = status,
        isMarketClosed = isClosed,
        sessionDirection = uiState.sessionPriceState.direction
    )

    val infiniteTransition = rememberInfiniteTransition(label = "badge_pulse")
    val pulseAlpha by infiniteTransition.animateFloat(
        initialValue = 0.35f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(
            animation = tween(1200, easing = FastOutSlowInEasing),
            repeatMode = RepeatMode.Reverse
        ),
        label = "pulseAlpha"
    )

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(20.dp))
            .background(HawklyxSurface)
            .border(1.dp, HawklyxBorder, RoundedCornerShape(20.dp))
            .padding(20.dp)
    ) {
        // LAYER A — Compact Instrument Header
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = appString(R.string.instrument_brent_spot),
                style = MaterialTheme.typography.labelMedium.copy(
                    letterSpacing = if (isRtl) 0.sp else 1.2.sp,
                    fontWeight = FontWeight.Bold,
                    color = HawklyxTextSecondary
                ),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false)
            )

            Spacer(modifier = Modifier.width(10.dp))

            StatusBadge(
                status = status,
                isRefreshing = isRefreshing,
                pulseAlpha = pulseAlpha
            )
        }

        Spacer(modifier = Modifier.height(14.dp))

        // LAYER B — Dominant Price Display (keep numeric price & unit strictly LTR)
        BoxWithConstraints(modifier = Modifier.fillMaxWidth()) {
            val isWide = maxWidth >= 420.dp
            if (isWide) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.Bottom,
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
                        Row(
                            verticalAlignment = Alignment.Bottom,
                            modifier = Modifier.weight(1f, fill = false)
                        ) {
                            Text(
                                text = observation?.formatted ?: "$--.--",
                                style = MaterialTheme.typography.displayLarge.copy(
                                    fontSize = 44.sp,
                                    fontWeight = FontWeight.Bold,
                                    letterSpacing = (-0.5).sp,
                                    color = priceColor
                                ),
                                maxLines = 1,
                                softWrap = false,
                                modifier = Modifier.alignByBaseline()
                            )
                            Spacer(modifier = Modifier.width(8.dp))
                            Text(
                                text = observation?.unit ?: appString(R.string.unit_usd_bbl),
                                style = MaterialTheme.typography.bodyMedium.copy(
                                    fontSize = 14.sp,
                                    fontWeight = FontWeight.Medium,
                                    color = HawklyxTextSecondary
                                ),
                                maxLines = 1,
                                softWrap = false,
                                modifier = Modifier
                                    .alignByBaseline()
                                    .padding(bottom = 2.dp)
                            )
                        }
                    }

                    Spacer(modifier = Modifier.width(8.dp))

                    // 24-Hour Price Change Indicator Pill
                    PriceChange24hBadge(
                        priceChange = uiState.priceChange24h,
                        modifier = Modifier.padding(bottom = 3.dp)
                    )
                }
            } else {
                Column(modifier = Modifier.fillMaxWidth()) {
                    CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
                        Row(
                            verticalAlignment = Alignment.Bottom,
                            modifier = Modifier.align(Alignment.Start)
                        ) {
                            Text(
                                text = observation?.formatted ?: "$--.--",
                                style = MaterialTheme.typography.displayLarge.copy(
                                    fontSize = 44.sp,
                                    fontWeight = FontWeight.Bold,
                                    letterSpacing = (-0.5).sp,
                                    color = priceColor
                                ),
                                maxLines = 1,
                                softWrap = false,
                                modifier = Modifier.alignByBaseline()
                            )
                            Spacer(modifier = Modifier.width(8.dp))
                            Text(
                                text = observation?.unit ?: appString(R.string.unit_usd_bbl),
                                style = MaterialTheme.typography.bodyMedium.copy(
                                    fontSize = 14.sp,
                                    fontWeight = FontWeight.Medium,
                                    color = HawklyxTextSecondary
                                ),
                                maxLines = 1,
                                softWrap = false,
                                modifier = Modifier
                                    .alignByBaseline()
                                    .padding(bottom = 2.dp)
                            )
                        }
                    }

                    Spacer(modifier = Modifier.height(8.dp))

                    // 24-Hour Price Change Indicator Pill
                    PriceChange24hBadge(
                        priceChange = uiState.priceChange24h
                    )
                }
            }
        }

        Spacer(modifier = Modifier.height(16.dp))
        HorizontalDivider(color = HawklyxBorder.copy(alpha = 0.6f), thickness = 1.dp)
        Spacer(modifier = Modifier.height(10.dp))

        // LAYER C — Minimal Market Metadata
        Column(
            modifier = Modifier.fillMaxWidth()
        ) {
            MetadataRow(
                label = appString(R.string.label_source_observation),
                timestamp = formatIsoTimestamp(observation?.asOf)
            )
            HorizontalDivider(color = HawklyxBorder.copy(alpha = 0.35f), thickness = 0.5.dp)
            MetadataRow(
                label = appString(R.string.label_last_edge_sync),
                timestamp = formatIsoTimestamp(observation?.fetchedAt)
            )
        }

        AnimatedVisibility(visible = !isClosed && statusMessage.isNotBlank()) {
            Text(
                text = statusMessage,
                style = MaterialTheme.typography.labelSmall.copy(
                    fontSize = 11.5.sp,
                    color = HawklyxTextMuted,
                    textAlign = TextAlign.Center
                ),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(top = 8.dp)
            )
        }
    }
}

@Composable
private fun MetadataRow(
    label: String,
    timestamp: String,
    modifier: Modifier = Modifier
) {
    BoxWithConstraints(modifier = modifier.fillMaxWidth()) {
        val isNarrow = maxWidth < 260.dp
        if (isNarrow) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(vertical = 5.dp)
            ) {
                Text(
                    text = label,
                    style = MaterialTheme.typography.labelSmall.copy(
                        fontSize = 11.5.sp,
                        color = HawklyxTextSecondary,
                        fontWeight = FontWeight.Medium
                    )
                )
                Spacer(modifier = Modifier.height(2.dp))
                CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
                    Text(
                        text = timestamp,
                        style = MaterialTheme.typography.bodyMedium.copy(
                            fontSize = 13.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = HawklyxTextPrimary
                        )
                    )
                }
            }
        } else {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(vertical = 6.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = label,
                    style = MaterialTheme.typography.bodySmall.copy(
                        fontSize = 12.sp,
                        color = HawklyxTextSecondary,
                        fontWeight = FontWeight.Medium
                    ),
                    modifier = Modifier.weight(1f, fill = false),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                Spacer(modifier = Modifier.width(10.dp))
                CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
                    Text(
                        text = timestamp,
                        style = MaterialTheme.typography.bodyMedium.copy(
                            fontSize = 12.5.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = HawklyxTextPrimary
                        ),
                        maxLines = 1
                    )
                }
            }
        }
    }
}

@Composable
private fun ScheduledCadenceCard(uiState: PriceUiState) {
    val isClosed = uiState.isMarketClosed
    val isRtl = LocalAppLanguage.current.isRtl
    val cadenceFormatted = if (isClosed) {
        appString(R.string.cadence_paused_value)
    } else {
        UtcRefreshSchedule.formatRemaining(uiState.cadenceRemainingSeconds)
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(16.dp))
            .background(HawklyxSurface)
            .border(1.dp, HawklyxBorder, RoundedCornerShape(16.dp))
            .padding(18.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp)
    ) {
        // 1. Compact Responsive Header without truncation
        BoxWithConstraints(modifier = Modifier.fillMaxWidth()) {
            val isNarrowHeader = maxWidth < 315.dp

            if (isNarrowHeader) {
                // Stacked responsive arrangement for narrow screens / larger font scales
                Column(
                    modifier = Modifier.fillMaxWidth(),
                    verticalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Box(
                            modifier = Modifier
                                .size(24.dp)
                                .clip(RoundedCornerShape(6.dp))
                                .background(HawklyxSurfaceVariant),
                            contentAlignment = Alignment.Center
                        ) {
                            Icon(
                                imageVector = Icons.Default.Schedule,
                                contentDescription = null,
                                tint = if (isClosed) HawklyxAmber else HawklyxEmerald,
                                modifier = Modifier.size(14.dp)
                            )
                        }
                        Spacer(modifier = Modifier.width(8.dp))
                        Text(
                            text = appString(R.string.cadence_section_title),
                            style = MaterialTheme.typography.labelMedium.copy(
                                letterSpacing = if (isRtl) 0.sp else 1.sp,
                                fontWeight = FontWeight.Bold,
                                color = HawklyxTextSecondary
                            ),
                            maxLines = 1,
                            softWrap = false
                        )
                    }

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.End
                    ) {
                        CadenceModeBadge(isClosed = isClosed)
                    }
                }
            } else {
                // Single-line arrangement when sufficient horizontal width exists
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier.weight(1f, fill = false)
                    ) {
                        Box(
                            modifier = Modifier
                                .size(24.dp)
                                .clip(RoundedCornerShape(6.dp))
                                .background(HawklyxSurfaceVariant),
                            contentAlignment = Alignment.Center
                        ) {
                            Icon(
                                imageVector = Icons.Default.Schedule,
                                contentDescription = null,
                                tint = if (isClosed) HawklyxAmber else HawklyxEmerald,
                                modifier = Modifier.size(14.dp)
                            )
                        }
                        Spacer(modifier = Modifier.width(8.dp))
                        Text(
                            text = appString(R.string.cadence_section_title),
                            style = MaterialTheme.typography.labelMedium.copy(
                                letterSpacing = if (isRtl) 0.sp else 0.8.sp,
                                fontWeight = FontWeight.Bold,
                                color = HawklyxTextSecondary
                            ),
                            maxLines = 1,
                            softWrap = false
                        )
                    }

                    Spacer(modifier = Modifier.width(8.dp))
                    CadenceModeBadge(isClosed = isClosed)
                }
            }
        }

        // 2. Primary Status Area: Precision Sync Instrument
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(12.dp))
                .background(HawklyxDarkBackground.copy(alpha = 0.6f))
                .border(0.75.dp, HawklyxBorder.copy(alpha = 0.5f), RoundedCornerShape(12.dp))
                .padding(horizontal = 16.dp, vertical = 12.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column(
                modifier = Modifier.weight(1f, fill = false)
            ) {
                Text(
                    text = if (isClosed) appString(R.string.cadence_paused_label) else appString(R.string.cadence_next_sync_label),
                    style = MaterialTheme.typography.labelSmall.copy(
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Medium,
                        color = HawklyxTextSecondary
                    )
                )
                Spacer(modifier = Modifier.height(2.dp))
                CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
                    Text(
                        text = cadenceFormatted,
                        style = MaterialTheme.typography.headlineMedium.copy(
                            fontFamily = if (isClosed && isRtl) FontFamily.Default else FontFamily.Monospace,
                            fontSize = if (isClosed) 20.sp else 24.sp,
                            fontWeight = FontWeight.Bold,
                            letterSpacing = if (isClosed) (if (isRtl) 0.sp else 0.5.sp) else 1.5.sp,
                            color = if (isClosed) HawklyxAmber else HawklyxEmerald
                        ),
                        maxLines = 1,
                        softWrap = false
                    )
                }
            }

            Spacer(modifier = Modifier.width(16.dp))

            // The Dominik Kissi Meridian Sphere Loader Instrument (authentically animated)
            HawklyxMeridianLoader(
                size = 38.dp,
                strokeWidth = 1.2.dp,
                accentColor = if (isClosed) HawklyxAmber else HawklyxEmerald,
                wireframeColor = (if (isClosed) HawklyxAmber else HawklyxEmerald).copy(alpha = 0.28f),
                rimBaseColor = (if (isClosed) HawklyxAmber else HawklyxEmerald).copy(alpha = 0.40f)
            )
        }

        // 3. Concise Supporting Explanation
        Text(
            text = if (isClosed) {
                appString(R.string.cadence_desc_closed)
            } else {
                appString(R.string.cadence_desc_open)
            },
            style = MaterialTheme.typography.bodyMedium.copy(
                fontSize = 11.5.sp,
                lineHeight = if (isRtl) 19.sp else 16.sp,
                color = HawklyxTextMuted
            )
        )
    }
}

@Composable
private fun StatusBadge(
    status: DataFreshnessStatus,
    isRefreshing: Boolean,
    pulseAlpha: Float
) {
    val isRtl = LocalAppLanguage.current.isRtl
    val (labelRes, dotColor) = when {
        isRefreshing -> R.string.status_refreshing to HawklyxEmerald
        status == DataFreshnessStatus.FRESH -> R.string.status_fresh to HawklyxEmerald
        status == DataFreshnessStatus.MARKET_CLOSED -> R.string.status_market_closed to HawklyxAmber
        status == DataFreshnessStatus.STALE -> R.string.status_stale to HawklyxAmber
        status == DataFreshnessStatus.QUOTA_EXHAUSTED -> R.string.status_quota_limit to HawklyxRed
        status == DataFreshnessStatus.PROVIDER_UNAVAILABLE -> R.string.status_unavailable to HawklyxAmber
        else -> R.string.status_no_data to HawklyxTextMuted
    }

    Row(
        modifier = Modifier
            .clip(RoundedCornerShape(6.dp))
            .background(dotColor.copy(alpha = 0.10f))
            .border(0.75.dp, dotColor.copy(alpha = 0.25f), RoundedCornerShape(6.dp))
            .padding(horizontal = 7.dp, vertical = 3.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Box(
            modifier = Modifier
                .size(6.dp)
                .alpha(if (status == DataFreshnessStatus.FRESH || isRefreshing) pulseAlpha else 1f)
                .clip(CircleShape)
                .background(dotColor)
        )
        Spacer(modifier = Modifier.width(5.dp))
        Text(
            text = appString(labelRes),
            style = MaterialTheme.typography.labelSmall.copy(
                fontSize = 10.5.sp,
                fontWeight = FontWeight.Bold,
                letterSpacing = if (isRtl) 0.sp else 0.6.sp,
                color = dotColor
            )
        )
    }
}

@Composable
private fun CadenceModeBadge(
    isClosed: Boolean,
    modifier: Modifier = Modifier
) {
    val isRtl = LocalAppLanguage.current.isRtl
    val (labelRes, accentColor) = if (isClosed) {
        R.string.status_market_closed to HawklyxAmber
    } else {
        R.string.cadence_mode_live to HawklyxEmerald
    }

    Row(
        modifier = modifier
            .clip(RoundedCornerShape(6.dp))
            .background(accentColor.copy(alpha = 0.10f))
            .border(0.75.dp, accentColor.copy(alpha = 0.25f), RoundedCornerShape(6.dp))
            .padding(horizontal = 7.dp, vertical = 3.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Box(
            modifier = Modifier
                .size(6.dp)
                .clip(CircleShape)
                .background(accentColor)
        )
        Spacer(modifier = Modifier.width(5.dp))
        Text(
            text = appString(labelRes),
            style = MaterialTheme.typography.labelSmall.copy(
                fontSize = 10.5.sp,
                fontWeight = FontWeight.Bold,
                letterSpacing = if (isRtl) 0.sp else 0.6.sp,
                color = accentColor
            ),
            maxLines = 1,
            softWrap = false
        )
    }
}

@Composable
private fun MarketProvenanceCard(observation: BrentPriceObservation?) {
    val isRtl = LocalAppLanguage.current.isRtl
    val defaultSource = appString(R.string.market_data_default)
    val upstreamSourceValue = if (observation == null || observation.source.isBlank() || observation.source == "Market Data") {
        defaultSource
    } else {
        observation.source
    }
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(16.dp))
            .background(HawklyxSurface)
            .border(1.dp, HawklyxBorder, RoundedCornerShape(16.dp))
            .padding(20.dp)
    ) {
        Text(
            text = appString(R.string.market_specs_title),
            style = MaterialTheme.typography.labelLarge.copy(
                letterSpacing = if (isRtl) 0.sp else 1.sp,
                fontWeight = FontWeight.Bold,
                color = HawklyxTextSecondary
            ),
            modifier = Modifier.padding(bottom = 6.dp)
        )

        ProvenanceRow(
            label = appString(R.string.spec_commodity_benchmark),
            value = if (isRtl) appString(R.string.instrument_brent_full) else (observation?.name ?: appString(R.string.instrument_brent_full))
        )
        ProvenanceRow(
            label = appString(R.string.spec_contract_symbol),
            value = observation?.code ?: "BRENT_CRUDE_USD",
            forceLtrValue = true
        )
        ProvenanceRow(
            label = appString(R.string.spec_denomination),
            value = appString(R.string.unit_usd_bbl_full)
        )
        ProvenanceRow(
            label = appString(R.string.spec_edge_upstream_source),
            value = upstreamSourceValue
        )
        ProvenanceRow(
            label = appString(R.string.spec_edge_coordination),
            value = "Cloudflare Durable Object",
            forceLtrValue = true
        )
        ProvenanceRow(
            label = appString(R.string.spec_refresh_schedule),
            value = appString(R.string.spec_refresh_schedule_value),
            showDivider = false
        )
    }
}

@Composable
private fun PriceChange24hBadge(
    priceChange: PriceChange24h,
    modifier: Modifier = Modifier
) {
    val (textColor, containerColor, borderColor, icon) = when {
        !priceChange.isAvailable -> Quad(
            HawklyxTextMuted,
            HawklyxSurfaceVariant,
            HawklyxBorder,
            null
        )
        priceChange.direction == PriceChangeDirection.POSITIVE -> Quad(
            HawklyxEmerald,
            HawklyxButtonEmeraldContainer,
            HawklyxButtonEmeraldBorder,
            Icons.Default.ArrowUpward
        )
        priceChange.direction == PriceChangeDirection.NEGATIVE -> Quad(
            HawklyxRed,
            HawklyxRed.copy(alpha = 0.12f),
            HawklyxRed.copy(alpha = 0.30f),
            Icons.Default.ArrowDownward
        )
        else -> Quad(
            HawklyxTextSecondary,
            HawklyxSurfaceVariant,
            HawklyxBorder,
            Icons.Default.ArrowForward
        )
    }

    CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
        Row(
            modifier = modifier
                .clip(RoundedCornerShape(8.dp))
                .background(containerColor)
                .border(1.dp, borderColor, RoundedCornerShape(8.dp))
                .padding(horizontal = 7.dp, vertical = 3.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            if (icon != null) {
                Icon(
                    imageVector = icon,
                    contentDescription = null,
                    tint = textColor,
                    modifier = Modifier.size(11.dp)
                )
                Spacer(modifier = Modifier.width(3.dp))
            }
            Text(
                text = if (priceChange.isAvailable) {
                    appString(R.string.label_24h_value, priceChange.formattedPercentage)
                } else {
                    appString(R.string.label_24h_placeholder)
                },
                style = MaterialTheme.typography.labelSmall.copy(
                    fontWeight = FontWeight.Bold,
                    fontSize = 11.sp,
                    color = textColor,
                    letterSpacing = 0.2.sp
                )
            )
        }
    }
}

private data class Quad<A, B, C, D>(val first: A, val second: B, val third: C, val fourth: D)

@Composable
private fun ProvenanceRow(
    label: String,
    value: String,
    showDivider: Boolean = true,
    forceLtrValue: Boolean = false
) {
    Column(modifier = Modifier.fillMaxWidth()) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(vertical = 5.dp)
        ) {
            Text(
                text = label,
                style = MaterialTheme.typography.labelSmall.copy(
                    fontSize = 11.sp,
                    color = HawklyxTextMuted,
                    fontWeight = FontWeight.Normal
                )
            )
            Spacer(modifier = Modifier.height(2.dp))
            if (forceLtrValue) {
                CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
                    Text(
                        text = value,
                        style = MaterialTheme.typography.bodyMedium.copy(
                            fontSize = 13.5.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = HawklyxTextPrimary
                        )
                    )
                }
            } else {
                Text(
                    text = value,
                    style = MaterialTheme.typography.bodyMedium.copy(
                        fontSize = 13.5.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = HawklyxTextPrimary
                    )
                )
            }
        }
        if (showDivider) {
            HorizontalDivider(color = HawklyxBorder.copy(alpha = 0.5f), thickness = 0.5.dp)
        }
    }
}

@Composable
private fun resolveLocalizedStatusMessage(uiState: PriceUiState): String {
    val raw = uiState.message
    val resId = when {
        uiState.isRefreshing -> R.string.msg_syncing
        uiState.status == DataFreshnessStatus.NO_DATA && !uiState.lastSyncSuccess && uiState.lastSyncAttemptTimeMs == 0L ->
            R.string.msg_awaiting_first_sync
        uiState.status == DataFreshnessStatus.NO_DATA && !uiState.lastSyncSuccess ->
            R.string.msg_network_failed_no_cache
        uiState.status == DataFreshnessStatus.PROVIDER_UNAVAILABLE && uiState.observation != null ->
            R.string.msg_offline_preserving
        uiState.status == DataFreshnessStatus.PROVIDER_UNAVAILABLE ->
            R.string.msg_network_failed_no_cache
        uiState.status == DataFreshnessStatus.QUOTA_EXHAUSTED ->
            R.string.msg_quota_exhausted
        uiState.status == DataFreshnessStatus.INVALID_RESPONSE ->
            R.string.msg_invalid_response
        uiState.status == DataFreshnessStatus.MARKET_CLOSED ->
            R.string.msg_market_closed_last_price
        uiState.status == DataFreshnessStatus.STALE && raw.contains("older", ignoreCase = true) ->
            R.string.msg_older_observation_preserved
        uiState.status == DataFreshnessStatus.STALE && raw.contains("cached", ignoreCase = true) ->
            R.string.msg_showing_cached
        uiState.status == DataFreshnessStatus.STALE ->
            R.string.msg_stale_observation
        uiState.status == DataFreshnessStatus.FRESH && raw.contains("cached", ignoreCase = true) ->
            R.string.msg_showing_cached
        uiState.status == DataFreshnessStatus.FRESH ->
            R.string.msg_price_up_to_date
        else -> R.string.msg_awaiting_first_sync
    }
    return appString(resId)
}

private fun formatIsoTimestamp(isoString: String?): String {
    return HawklyxTimeUtils.formatIsoToLocalTime(isoString)
}
