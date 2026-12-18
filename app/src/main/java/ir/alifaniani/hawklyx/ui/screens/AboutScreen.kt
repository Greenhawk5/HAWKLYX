package ir.alifaniani.hawklyx.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.OpenInNew
import androidx.compose.material.icons.filled.Assessment
import androidx.compose.material.icons.filled.Code
import androidx.compose.material.icons.filled.Language
import androidx.compose.material.icons.filled.Layers
import androidx.compose.material.icons.filled.Security
import androidx.compose.material.icons.filled.Shield
import androidx.compose.material.icons.filled.Speed
import androidx.compose.material.icons.filled.TouchApp
import androidx.compose.material.icons.filled.Widgets
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import ir.alifaniani.hawklyx.R
import ir.alifaniani.hawklyx.data.model.BrentPriceObservation
import ir.alifaniani.hawklyx.ui.theme.HawklyxBorder
import ir.alifaniani.hawklyx.ui.theme.HawklyxDarkBackground
import ir.alifaniani.hawklyx.ui.theme.HawklyxEmerald
import ir.alifaniani.hawklyx.ui.theme.HawklyxSurface
import ir.alifaniani.hawklyx.ui.theme.HawklyxSurfaceVariant
import ir.alifaniani.hawklyx.ui.theme.HawklyxTextMuted
import ir.alifaniani.hawklyx.ui.theme.HawklyxTextPrimary
import ir.alifaniani.hawklyx.ui.theme.HawklyxTextSecondary
import ir.alifaniani.hawklyx.util.LocalAppLanguage
import ir.alifaniani.hawklyx.util.appString

@Composable
fun AboutScreen(
    onNavigateBack: () -> Unit,
    observation: BrentPriceObservation? = null,
    modifier: Modifier = Modifier
) {
    val scrollState = rememberScrollState()
    val uriHandler = LocalUriHandler.current
    val isRtl = LocalAppLanguage.current.isRtl
    val bodyLineHeight = if (isRtl) 24.sp else 22.sp
    val defaultSource = appString(R.string.market_data_default)
    val upstreamSourceValue = if (observation == null || observation.source.isBlank() || observation.source == "Market Data") {
        defaultSource
    } else {
        observation.source
    }

    Column(
        modifier = modifier
            .fillMaxSize()
            .background(HawklyxDarkBackground)
            .verticalScroll(scrollState)
            .padding(horizontal = 20.dp, vertical = 16.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp)
    ) {
        // Navigation Bar (bounded full-surface ripple matching Home action bar)
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Surface(
                onClick = onNavigateBack,
                shape = RoundedCornerShape(12.dp),
                color = HawklyxSurfaceVariant,
                border = BorderStroke(1.dp, HawklyxBorder),
                modifier = Modifier.size(44.dp)
            ) {
                Box(contentAlignment = Alignment.Center) {
                    Icon(
                        imageVector = Icons.AutoMirrored.Filled.ArrowBack,
                        contentDescription = appString(R.string.cd_return_home),
                        tint = HawklyxTextPrimary,
                        modifier = Modifier.size(20.dp)
                    )
                }
            }
            Spacer(modifier = Modifier.width(16.dp))
            Text(
                text = appString(R.string.about_title),
                style = MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.Bold),
                color = HawklyxTextPrimary
            )
        }

        // Hero Brand Showcase Card
        HeroBrandCard()

        // Section: Product Purpose
        AboutSectionCard(
            title = appString(R.string.about_purpose_title),
            icon = Icons.Default.Shield
        ) {
            Text(
                text = appString(R.string.about_purpose_p1),
                style = MaterialTheme.typography.bodyMedium.copy(
                    lineHeight = bodyLineHeight,
                    color = HawklyxTextSecondary
                )
            )
            Spacer(modifier = Modifier.height(8.dp))
            Text(
                text = appString(R.string.about_purpose_p2),
                style = MaterialTheme.typography.bodyMedium.copy(
                    lineHeight = bodyLineHeight,
                    color = HawklyxTextSecondary
                )
            )
        }

        // Section: Home-Screen Widget (Relocated and refined notice)
        AboutSectionCard(
            title = appString(R.string.about_widget_title),
            icon = Icons.Default.Widgets
        ) {
            Text(
                text = appString(R.string.about_widget_desc),
                style = MaterialTheme.typography.bodyMedium.copy(
                    lineHeight = bodyLineHeight,
                    color = HawklyxTextSecondary
                )
            )
            Spacer(modifier = Modifier.height(12.dp))
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(10.dp))
                    .background(HawklyxSurfaceVariant)
                    .border(1.dp, HawklyxBorder, RoundedCornerShape(10.dp))
                    .padding(horizontal = 14.dp, vertical = 12.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Box(
                    modifier = Modifier
                        .size(26.dp)
                        .clip(CircleShape)
                        .background(HawklyxEmerald.copy(alpha = 0.15f)),
                    contentAlignment = Alignment.Center
                ) {
                    Icon(
                        imageVector = Icons.Default.TouchApp,
                        contentDescription = null,
                        tint = HawklyxEmerald,
                        modifier = Modifier.size(15.dp)
                    )
                }
                Spacer(modifier = Modifier.width(12.dp))
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = appString(R.string.about_widget_howto_label),
                        style = MaterialTheme.typography.labelSmall.copy(
                            fontSize = 11.sp,
                            color = HawklyxTextMuted,
                            fontWeight = FontWeight.Medium
                        )
                    )
                    Spacer(modifier = Modifier.height(2.dp))
                    Text(
                        text = appString(R.string.about_widget_howto_desc),
                        style = MaterialTheme.typography.bodySmall.copy(
                            fontSize = 13.sp,
                            lineHeight = if (isRtl) 20.sp else 18.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = HawklyxTextPrimary
                        )
                    )
                }
            }
        }

        // Section: Architecture & Zero-Trust Security
        AboutSectionCard(
            title = appString(R.string.about_architecture_title),
            icon = Icons.Default.Layers
        ) {
            Text(
                text = appString(R.string.about_architecture_p1),
                style = MaterialTheme.typography.bodyMedium.copy(
                    lineHeight = bodyLineHeight,
                    color = HawklyxTextSecondary
                )
            )
            Spacer(modifier = Modifier.height(10.dp))
            Text(
                text = appString(R.string.about_architecture_p2),
                style = MaterialTheme.typography.bodyMedium.copy(
                    lineHeight = bodyLineHeight,
                    color = HawklyxTextSecondary
                )
            )
        }

        // Section: Cadence & Policies (Redesigned responsive layout, quota row removed)
        AboutSectionCard(
            title = appString(R.string.about_cadence_title),
            icon = Icons.Default.Speed
        ) {
            InformationRow(
                label = appString(R.string.about_background_cadence_label),
                value = appString(R.string.about_background_cadence_value)
            )
            InformationRow(
                label = appString(R.string.about_offline_fallback_label),
                value = appString(R.string.about_offline_fallback_value),
                showDivider = false
            )
        }

        // Section: Market Specifications (Stacked responsive layout matching Refresh Cadence)
        AboutSectionCard(
            title = appString(R.string.market_specs_title),
            icon = Icons.Default.Assessment
        ) {
            InformationRow(
                label = appString(R.string.spec_commodity_benchmark),
                value = if (isRtl) appString(R.string.instrument_brent_full) else (observation?.name ?: appString(R.string.instrument_brent_full))
            )
            InformationRow(
                label = appString(R.string.spec_contract_symbol),
                value = observation?.code ?: "BRENT_CRUDE_USD",
                forceLtrValue = true
            )
            InformationRow(
                label = appString(R.string.spec_denomination),
                value = appString(R.string.unit_usd_bbl_full)
            )
            InformationRow(
                label = appString(R.string.spec_edge_upstream_source),
                value = upstreamSourceValue
            )
            InformationRow(
                label = appString(R.string.spec_edge_coordination),
                value = "Cloudflare Durable Object",
                forceLtrValue = true
            )
            InformationRow(
                label = appString(R.string.spec_refresh_schedule),
                value = appString(R.string.spec_refresh_schedule_value),
                showDivider = false
            )
        }

        // Section: Project & Developer Links (Simplified titles with matching trailing icons)
        AboutSectionCard(
            title = appString(R.string.about_links_title),
            icon = Icons.Default.Code
        ) {
            Text(
                text = appString(R.string.about_links_desc),
                style = MaterialTheme.typography.bodyMedium.copy(
                    lineHeight = if (isRtl) 22.sp else 18.sp,
                    color = HawklyxTextSecondary
                )
            )
            Spacer(modifier = Modifier.height(12.dp))

            // Portfolio Link Card
            ExternalLinkTile(
                icon = Icons.Default.Language,
                title = "Portfolio",
                url = "https://alifaniani.ir",
                onClick = { uriHandler.openUri("https://alifaniani.ir") }
            )

            Spacer(modifier = Modifier.height(8.dp))

            // GitHub Repository Link Card
            ExternalLinkTile(
                icon = Icons.Default.Code,
                title = "GitHub",
                url = "https://github.com/Greenhawk5/HAWKLYX",
                onClick = { uriHandler.openUri("https://github.com/Greenhawk5/HAWKLYX") }
            )
        }

        // Section: Technical Specifications (Matching stacked responsive layout)
        AboutSectionCard(
            title = appString(R.string.about_system_specs_title),
            icon = Icons.Default.Security
        ) {
            InformationRow(
                label = appString(R.string.spec_app_version),
                value = "1.5.0 (Build 3)",
                forceLtrValue = true
            )
            InformationRow(
                label = appString(R.string.spec_app_id),
                value = "ir.alifaniani.hawklyx",
                forceLtrValue = true
            )
            InformationRow(
                label = appString(R.string.spec_target_sdk),
                value = "Android 15 (API 37)",
                forceLtrValue = true
            )
            InformationRow(
                label = appString(R.string.spec_min_sdk),
                value = "Android 8.0 (API 26)",
                forceLtrValue = true
            )
            MarketProviderAttributionCard(
                label = appString(R.string.spec_market_data_provider),
                providerName = "TickerLayer",
                displayUrl = "tickerlayer.com",
                onClick = { uriHandler.openUri("https://tickerlayer.com") }
            )
        }

        Spacer(modifier = Modifier.height(20.dp))
    }
}

@Composable
private fun HeroBrandCard() {
    val isRtl = LocalAppLanguage.current.isRtl
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(20.dp))
            .background(HawklyxSurface)
            .border(1.dp, HawklyxBorder, RoundedCornerShape(20.dp))
            .padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        // Direct prominent falcon artwork without redundant outer icon container
        Image(
            painter = painterResource(id = R.drawable.hawklyx_logo),
            contentDescription = appString(R.string.cd_hawklyx_brand_mark),
            modifier = Modifier.size(128.dp),
            contentScale = ContentScale.Fit
        )

        Spacer(modifier = Modifier.height(16.dp))

        Text(
            text = appString(R.string.app_name),
            style = MaterialTheme.typography.headlineMedium.copy(
                fontWeight = FontWeight.Bold,
                letterSpacing = 3.sp,
                color = HawklyxTextPrimary
            )
        )

        Text(
            text = appString(R.string.app_subtitle),
            style = MaterialTheme.typography.labelMedium.copy(
                letterSpacing = if (isRtl) 0.sp else 1.sp,
                color = HawklyxEmerald
            )
        )
    }
}

@Composable
private fun AboutSectionCard(
    title: String,
    icon: ImageVector,
    content: @Composable () -> Unit
) {
    val isRtl = LocalAppLanguage.current.isRtl
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(16.dp))
            .background(HawklyxSurface)
            .border(1.dp, HawklyxBorder, RoundedCornerShape(16.dp))
            .padding(20.dp)
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.padding(bottom = 12.dp)
        ) {
            Box(
                modifier = Modifier
                    .size(28.dp)
                    .clip(RoundedCornerShape(6.dp))
                    .background(HawklyxSurfaceVariant),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    imageVector = icon,
                    contentDescription = null,
                    tint = HawklyxEmerald,
                    modifier = Modifier.size(16.dp)
                )
            }
            Spacer(modifier = Modifier.width(10.dp))
            Text(
                text = title,
                style = MaterialTheme.typography.labelLarge.copy(
                    letterSpacing = if (isRtl) 0.sp else 1.sp,
                    fontWeight = FontWeight.Bold,
                    color = HawklyxTextSecondary
                )
            )
        }

        HorizontalDivider(color = HawklyxBorder, thickness = 1.dp)
        Spacer(modifier = Modifier.height(12.dp))

        content()
    }
}

@Composable
private fun InformationRow(
    label: String,
    value: String,
    showDivider: Boolean = true,
    forceLtrValue: Boolean = false
) {
    Column(
        modifier = Modifier.fillMaxWidth()
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(vertical = 6.dp)
        ) {
            Text(
                text = label,
                style = MaterialTheme.typography.labelSmall.copy(
                    fontSize = 11.sp,
                    color = HawklyxTextMuted,
                    fontWeight = FontWeight.Normal
                )
            )
            Spacer(modifier = Modifier.height(3.dp))
            if (forceLtrValue) {
                CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
                    Text(
                        text = value,
                        style = MaterialTheme.typography.bodyMedium.copy(
                            fontSize = 14.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = HawklyxTextPrimary
                        )
                    )
                }
            } else {
                Text(
                    text = value,
                    style = MaterialTheme.typography.bodyMedium.copy(
                        fontSize = 14.sp,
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
private fun MarketProviderAttributionCard(
    label: String,
    providerName: String,
    displayUrl: String,
    onClick: () -> Unit
) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(top = 6.dp)
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelSmall.copy(
                fontSize = 11.sp,
                color = HawklyxTextMuted,
                fontWeight = FontWeight.Normal
            )
        )
        Spacer(modifier = Modifier.height(6.dp))
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(10.dp))
                .background(HawklyxSurfaceVariant)
                .border(1.dp, HawklyxBorder, RoundedCornerShape(10.dp))
                .clickable(onClick = onClick)
                .padding(horizontal = 12.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Icon(
                imageVector = Icons.Default.Language,
                contentDescription = null,
                tint = HawklyxEmerald,
                modifier = Modifier.size(18.dp)
            )
            Spacer(modifier = Modifier.width(10.dp))
            Column(modifier = Modifier.weight(1f)) {
                CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
                    Text(
                        text = providerName,
                        style = MaterialTheme.typography.bodyMedium.copy(
                            fontSize = 13.5.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = HawklyxTextPrimary
                        )
                    )
                }
                Spacer(modifier = Modifier.height(1.dp))
                CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
                    Text(
                        text = displayUrl,
                        style = MaterialTheme.typography.labelSmall.copy(
                            fontSize = 11.sp,
                            color = HawklyxTextMuted
                        )
                    )
                }
            }
            Spacer(modifier = Modifier.width(8.dp))
            Icon(
                imageVector = Icons.AutoMirrored.Filled.OpenInNew,
                contentDescription = appString(R.string.cd_open_provider_website, providerName),
                tint = HawklyxTextSecondary,
                modifier = Modifier.size(16.dp)
            )
        }
    }
}

@Composable
private fun ExternalLinkTile(
    icon: ImageVector,
    title: String,
    url: String,
    onClick: () -> Unit
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(10.dp))
            .background(HawklyxSurfaceVariant)
            .border(1.dp, HawklyxBorder, RoundedCornerShape(10.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Icon(
            imageVector = icon,
            contentDescription = null,
            tint = HawklyxEmerald,
            modifier = Modifier.size(20.dp)
        )
        Spacer(modifier = Modifier.width(12.dp))
        Column(
            modifier = Modifier.weight(1f)
        ) {
            CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
                Text(
                    text = title,
                    style = MaterialTheme.typography.bodyMedium.copy(
                        fontWeight = FontWeight.SemiBold,
                        color = HawklyxTextPrimary
                    )
                )
            }
            Spacer(modifier = Modifier.height(2.dp))
            CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
                Text(
                    text = url,
                    style = MaterialTheme.typography.labelSmall.copy(
                        fontSize = 12.sp,
                        color = HawklyxTextMuted
                    )
                )
            }
        }
        Spacer(modifier = Modifier.width(10.dp))
        Icon(
            imageVector = Icons.AutoMirrored.Filled.OpenInNew,
            contentDescription = appString(R.string.cd_open_in_browser, title),
            tint = HawklyxTextSecondary,
            modifier = Modifier.size(18.dp)
        )
    }
}
